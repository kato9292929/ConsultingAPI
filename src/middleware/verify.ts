import { Context, Next } from 'hono';
import { Env } from '../types';
import { build402Response, generateRequestId, parsePaymentHeader } from './x402';
import { submitAndVerifyTransfer, PaymentError } from '../lib/solana';
import { isTxUsed, markTxUsed, checkAndIncrementRateLimit } from '../lib/kv';

// USDC has 6 decimal places
const USDC_DECIMALS = 6;

function toAtomics(usdAmount: number): bigint {
  return BigInt(Math.round(usdAmount * 10 ** USDC_DECIMALS));
}

// Returns a Hono middleware that enforces x402 payment for the given USD price.
export function requirePayment(priceUsd: number) {
  return async (c: Context<{ Bindings: Env }>, next: Next): Promise<Response | void> => {
    const paymentHeader = c.req.header('X-PAYMENT');

    if (!paymentHeader) {
      const requestId = generateRequestId();
      return build402Response(c, priceUsd, requestId);
    }

    const parsed = parsePaymentHeader(paymentHeader);
    if (!parsed) {
      return c.json({ error: 'invalid_payment', detail: 'Malformed X-PAYMENT header' }, 400);
    }

    const expectedAmount = toAtomics(priceUsd);

    let signature: string;
    let fromOwner: string;

    try {
      const result = await submitAndVerifyTransfer(
        parsed.transaction,
        c.env.PAYMENT_WALLET_ADDRESS,
        expectedAmount,
        c.env.USDC_MINT,
        c.env.HELIUS_API_KEY
      );
      signature = result.signature;
      fromOwner = result.fromOwner;
    } catch (err) {
      if (err instanceof PaymentError) {
        return c.json({ error: err.code, detail: err.message }, 400);
      }
      console.error('Unexpected error in payment verification:', err);
      return c.json({ error: 'invalid_payment', detail: 'Payment verification failed' }, 400);
    }

    // Replay attack prevention: check if this tx signature was already used
    if (await isTxUsed(c.env.USED_TX, signature)) {
      return c.json({ error: 'payment_already_used', signature }, 400);
    }

    // Rate limit by paying wallet (allow 100 req/hr)
    const allowed = await checkAndIncrementRateLimit(c.env.RATE_LIMIT, fromOwner);
    if (!allowed) {
      return c.json({ error: 'rate_limit_exceeded', detail: 'Max 100 requests per hour' }, 429);
    }

    // Mark tx as used BEFORE proxying to prevent racing double-spend
    await markTxUsed(c.env.USED_TX, signature);

    // Store verified signature on context for logging downstream
    c.set('paymentSignature' as never, signature);

    await next();
  };
}
