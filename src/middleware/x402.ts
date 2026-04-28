import { Context } from 'hono';
import { Env, PaymentRequiredResponse } from '../types';

// USDC has 6 decimal places on Solana
const USDC_DECIMALS = 6;

function toUsdcAtomics(usdAmount: number): number {
  return Math.round(usdAmount * 10 ** USDC_DECIMALS);
}

export function build402Response(
  c: Context<{ Bindings: Env }>,
  priceUsd: number,
  requestId: string
): Response {
  const body: PaymentRequiredResponse = {
    x402Version: 1,
    price: `${priceUsd} USDC`,
    token: 'USDC',
    chain: 'solana',
    payTo: c.env.PAYMENT_WALLET_ADDRESS,
    memo: requestId,
    usdcAmount: toUsdcAtomics(priceUsd),
    usdcDecimals: USDC_DECIMALS,
  };

  return c.json(body, 402);
}

export function generateRequestId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function parsePaymentHeader(header: string): { transaction: string } | null {
  try {
    const decoded = atob(header);
    const parsed = JSON.parse(decoded);
    if (typeof parsed.transaction !== 'string') return null;
    return { transaction: parsed.transaction };
  } catch {
    return null;
  }
}
