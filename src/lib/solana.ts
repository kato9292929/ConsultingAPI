// Helius RPC client and Solana transaction utilities.
// Uses @solana/web3.js via the nodejs_compat shim in Cloudflare Workers.
// All Buffer usage is replaced with Uint8Array / web-standard APIs so this
// file type-checks under the @cloudflare/workers-types environment.

import {
  Connection,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js';
import { TOKEN_PROGRAM_ID } from '@solana/spl-token';

// SPL Token Transfer instruction discriminant
const TRANSFER_DISCRIMINANT = 3;

export interface VerifiedTransfer {
  signature: string;
  fromOwner: string;
  toTokenAccount: string;
  amount: bigint; // USDC atomics (6 decimals)
  mint: string;
}

export function makeConnection(heliusApiKey: string): Connection {
  return new Connection(
    `https://mainnet.helius-rpc.com/?api-key=${heliusApiKey}`,
    { commitment: 'confirmed' }
  );
}

// Decode a base64 string → Uint8Array (works in Workers without Node Buffer)
function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

// Deserialize, verify, submit, and confirm a USDC SPL Transfer transaction.
export async function submitAndVerifyTransfer(
  txBase64: string,
  expectedRecipientWallet: string,
  expectedAmountAtomics: bigint,
  usdcMint: string,
  heliusApiKey: string
): Promise<VerifiedTransfer> {
  const connection = makeConnection(heliusApiKey);

  let txBytes: Uint8Array;
  try {
    txBytes = base64ToUint8Array(txBase64);
  } catch {
    throw new PaymentError('invalid_payment', 'Cannot decode transaction base64');
  }

  let tx: Transaction;
  try {
    tx = Transaction.from(txBytes);
  } catch {
    throw new PaymentError('invalid_payment', 'Cannot deserialize transaction');
  }

  if (!tx.signature) {
    throw new PaymentError('invalid_payment', 'Transaction is not signed');
  }

  const transferIx = findSplTransferInstruction(tx);
  if (!transferIx) {
    throw new PaymentError('invalid_payment', 'No SPL token transfer instruction found');
  }

  const amount = readTransferAmount(transferIx.data);
  if (amount !== expectedAmountAtomics) {
    throw new PaymentError(
      'invalid_payment',
      `Amount mismatch: expected ${expectedAmountAtomics}, got ${amount}`
    );
  }

  if (transferIx.keys.length < 3) {
    throw new PaymentError('invalid_payment', 'Malformed transfer instruction accounts');
  }

  const destinationTokenAccount = transferIx.keys[1].pubkey.toBase58();

  // Fetch on-chain account data for the destination ATA to verify mint and owner
  const destAccountInfo = await connection.getParsedAccountInfo(
    new PublicKey(destinationTokenAccount)
  );

  if (!destAccountInfo.value) {
    throw new PaymentError('invalid_payment', 'Destination token account not found on-chain');
  }

  type ParsedTokenData = { parsed?: { info?: { mint?: string; owner?: string } } };
  const parsedData = (destAccountInfo.value.data as ParsedTokenData).parsed;
  if (!parsedData?.info) {
    throw new PaymentError('invalid_payment', 'Cannot parse destination token account data');
  }

  const { mint, owner } = parsedData.info;

  if (mint !== usdcMint) {
    throw new PaymentError('invalid_payment', `Wrong token mint: expected USDC, got ${mint}`);
  }

  if (owner !== expectedRecipientWallet) {
    throw new PaymentError(
      'invalid_payment',
      `Wrong recipient: expected ${expectedRecipientWallet}, got ${owner}`
    );
  }

  let signature: string;
  try {
    // sendRawTransaction accepts Uint8Array — no Node Buffer needed
    signature = await connection.sendRawTransaction(txBytes, {
      skipPreflight: false,
      maxRetries: 3,
    });
    // Poll until confirmed (commitment: 'confirmed')
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
    await connection.confirmTransaction(
      { signature, blockhash, lastValidBlockHeight },
      'confirmed'
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new PaymentError('invalid_payment', `Transaction failed: ${msg}`);
  }

  return {
    signature,
    fromOwner: transferIx.keys[2].pubkey.toBase58(),
    toTokenAccount: destinationTokenAccount,
    amount,
    mint: mint ?? usdcMint,
  };
}

function findSplTransferInstruction(tx: Transaction): TransactionInstruction | null {
  for (const ix of tx.instructions) {
    if (!ix.programId.equals(TOKEN_PROGRAM_ID)) continue;
    if (ix.data.length >= 9 && ix.data[0] === TRANSFER_DISCRIMINANT) {
      return ix;
    }
  }
  return null;
}

function readTransferAmount(data: Uint8Array): bigint {
  // bytes 1–8 are a little-endian u64 encoding the token amount
  const view = new DataView(data.buffer, data.byteOffset + 1, 8);
  return view.getBigUint64(0, true);
}

export class PaymentError extends Error {
  constructor(
    public readonly code: 'invalid_payment' | 'payment_already_used',
    message: string
  ) {
    super(message);
    this.name = 'PaymentError';
  }
}
