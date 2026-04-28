// KV helpers for replay prevention and rate limiting.

const TX_TTL_SECONDS = 86400; // 24 hours
const RATE_LIMIT_WINDOW_SECONDS = 3600; // 1 hour
const RATE_LIMIT_MAX_REQUESTS = 100;

export async function markTxUsed(kv: KVNamespace, signature: string): Promise<void> {
  await kv.put(`tx:${signature}`, '1', { expirationTtl: TX_TTL_SECONDS });
}

export async function isTxUsed(kv: KVNamespace, signature: string): Promise<boolean> {
  const val = await kv.get(`tx:${signature}`);
  return val !== null;
}

// Returns false if the wallet is over the rate limit, true if allowed.
export async function checkAndIncrementRateLimit(
  kv: KVNamespace,
  walletAddress: string
): Promise<boolean> {
  const key = `rate:${walletAddress}`;
  const raw = await kv.get(key);
  const count = raw ? parseInt(raw, 10) : 0;

  if (count >= RATE_LIMIT_MAX_REQUESTS) return false;

  // Increment; set TTL only on first write so the window is fixed, not sliding.
  await kv.put(key, String(count + 1), {
    expirationTtl: count === 0 ? RATE_LIMIT_WINDOW_SECONDS : undefined,
  });
  return true;
}
