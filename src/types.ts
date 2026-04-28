export interface Env {
  HELIUS_API_KEY: string;
  CMC_API_KEY: string;
  PAYMENT_WALLET_ADDRESS: string;
  USDC_MINT: string;
  USED_TX: KVNamespace;
  RATE_LIMIT: KVNamespace;
}

export interface PaymentRequiredResponse {
  x402Version: number;
  price: string;
  token: string;
  chain: string;
  payTo: string;
  memo: string;
  usdcAmount: number;
  usdcDecimals: number;
}

export interface PaymentHeader {
  transaction: string; // base64-encoded signed transaction
  requestId: string;
}

export type RoutePrice = 0.0005 | 0.001;

export interface RouteConfig {
  cmcPath: string;
  price: RoutePrice;
  cmcParams?: Record<string, string>;
}
