/**
 * x402 payment gateway test script.
 *
 * Simulates a paying agent:
 *   1. Generates (or loads) a Solana keypair
 *   2. Sends a request to the gateway → expects 402
 *   3. Builds + signs a USDC SPL Transfer matching the 402 response
 *   4. Re-sends the request with X-PAYMENT header → expects 200
 *
 * Prerequisites:
 *   - The keypair must hold SOL (for fees) and USDC on mainnet, OR
 *     set GATEWAY_URL to a local wrangler dev instance and use devnet.
 *   - Set environment variables below or export them in your shell.
 *
 * Usage:
 *   GATEWAY_URL=http://localhost:8787 \
 *   PAYER_SECRET_KEY=<base58-or-json-array> \
 *   npx tsx test.ts
 */

import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  SystemProgram,
  LAMPORTS_PER_SOL,
} from '@solana/web3.js';
import {
  getOrCreateAssociatedTokenAccount,
  createTransferInstruction,
  getAssociatedTokenAddress,
  TOKEN_PROGRAM_ID,
} from '@solana/spl-token';
import bs58 from 'bs58';

// ── Configuration ────────────────────────────────────────────────────────────

const GATEWAY_URL = process.env.GATEWAY_URL ?? 'https://x402jp.com';
const HELIUS_API_KEY = process.env.HELIUS_API_KEY ?? '';
const RPC_URL = HELIUS_API_KEY
  ? `https://mainnet.helius-rpc.com/?api-key=${HELIUS_API_KEY}`
  : 'https://api.mainnet-beta.solana.com';

// Accept secret key as base58 string or JSON uint8 array
function loadKeypair(): Keypair {
  const raw = process.env.PAYER_SECRET_KEY;
  if (!raw) {
    console.warn('No PAYER_SECRET_KEY found — generating a throwaway keypair (NO FUNDS)');
    return Keypair.generate();
  }
  try {
    const arr = JSON.parse(raw) as number[];
    return Keypair.fromSecretKey(Uint8Array.from(arr));
  } catch {
    return Keypair.fromSecretKey(bs58.decode(raw));
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

interface Payment402Response {
  x402Version: number;
  price: string;
  token: string;
  chain: string;
  payTo: string;
  memo: string;
  usdcAmount: number;
  usdcDecimals: number;
}

async function requestWithoutPayment(path: string): Promise<Payment402Response> {
  const res = await fetch(`${GATEWAY_URL}${path}`);
  if (res.status !== 402) {
    throw new Error(`Expected 402, got ${res.status}: ${await res.text()}`);
  }
  const body = (await res.json()) as Payment402Response;
  console.log('\n[402] Payment required:');
  console.log(JSON.stringify(body, null, 2));
  return body;
}

async function buildPaymentTransaction(
  connection: Connection,
  payer: Keypair,
  payTo: string,
  usdcMint: string,
  amountAtomics: number
): Promise<string> {
  const mintPubkey = new PublicKey(usdcMint);
  const recipientPubkey = new PublicKey(payTo);

  // Get/create source ATA for payer
  const sourceAta = await getOrCreateAssociatedTokenAccount(
    connection,
    payer,
    mintPubkey,
    payer.publicKey
  );

  // Get destination ATA (must already exist on mainnet — recipient creates it once)
  const destinationAta = await getAssociatedTokenAddress(mintPubkey, recipientPubkey);

  // Check destination exists
  const destInfo = await connection.getAccountInfo(destinationAta);
  if (!destInfo) {
    throw new Error(
      `Destination ATA ${destinationAta.toBase58()} does not exist. ` +
        'Create it by sending a small USDC amount to the payment wallet first.'
    );
  }

  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');

  const tx = new Transaction({
    feePayer: payer.publicKey,
    recentBlockhash: blockhash,
  }).add(
    createTransferInstruction(
      sourceAta.address,
      destinationAta,
      payer.publicKey,
      amountAtomics,
      [],
      TOKEN_PROGRAM_ID
    )
  );

  tx.sign(payer);

  const serialized = tx.serialize();
  return Buffer.from(serialized).toString('base64');
}

async function requestWithPayment(
  path: string,
  txBase64: string
): Promise<unknown> {
  const paymentHeader = btoa(JSON.stringify({ transaction: txBase64 }));

  const res = await fetch(`${GATEWAY_URL}${path}`, {
    headers: { 'X-PAYMENT': paymentHeader },
  });

  const body = await res.json();
  console.log(`\n[${res.status}] Gateway response:`);
  console.log(JSON.stringify(body, null, 2));

  if (!res.ok) {
    throw new Error(`Request failed with status ${res.status}`);
  }

  const sig = res.headers.get('X-Payment-Signature');
  if (sig) console.log(`\n[✓] Confirmed tx signature: ${sig}`);

  return body;
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const payer = loadKeypair();
  console.log(`Payer public key: ${payer.publicKey.toBase58()}`);

  const connection = new Connection(RPC_URL, 'confirmed');

  const balance = await connection.getBalance(payer.publicKey);
  console.log(`SOL balance: ${balance / LAMPORTS_PER_SOL} SOL`);

  const testPath = '/v1/price/BTC';
  const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

  // Step 1: request without payment → get 402
  const payment402 = await requestWithoutPayment(testPath);

  // Step 2: build and sign USDC transfer matching the 402 terms
  console.log('\nBuilding USDC transfer transaction...');
  const txBase64 = await buildPaymentTransaction(
    connection,
    payer,
    payment402.payTo,
    USDC_MINT,
    payment402.usdcAmount
  );

  // Step 3: retry request with X-PAYMENT header
  console.log('Sending request with X-PAYMENT header...');
  const data = await requestWithPayment(testPath, txBase64);

  console.log('\n[✓] Full x402 flow completed successfully.');
}

main().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
