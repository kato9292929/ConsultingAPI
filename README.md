# x402 Payment Gateway — Consulting API

A Cloudflare Worker that sits in front of the CoinMarketCap API and enforces the [x402 payment protocol](https://x402.org) using USDC on Solana. Every successful request requires an on-chain SPL Token transfer; the worker verifies the transaction via Helius RPC before proxying to CoinMarketCap.

## Endpoints

| Route | Price | CMC upstream |
|---|---|---|
| `GET /v1/price/:symbol` | $0.0005 USDC | `/v2/cryptocurrency/quotes/latest` |
| `GET /v1/listings` | $0.001 USDC | `/v1/cryptocurrency/listings/latest` |
| `GET /v1/global` | $0.0005 USDC | `/v1/global-metrics/quotes/latest` |
| `GET /health` | free | — |

## Payment flow

```
Client                           Worker                         Helius / CMC
  │                                │                                │
  │── GET /v1/price/BTC ──────────▶│                                │
  │                                │─── 402 Payment Required ──────▶│
  │◀── 402 {payTo, memo, amount} ──│                                │
  │                                │                                │
  │  (client builds + signs USDC   │                                │
  │   SPL Transfer tx off-chain)   │                                │
  │                                │                                │
  │── GET /v1/price/BTC ──────────▶│                                │
  │   X-PAYMENT: <base64 payload>  │                                │
  │                                │─── verify tx (on-chain) ──────▶│
  │                                │◀── confirmed signature ────────│
  │                                │─── proxy to CMC ──────────────▶│
  │◀── 200 {CMC data} ─────────────│◀── CMC response ───────────────│
```

### X-PAYMENT header format

```
X-PAYMENT: base64(JSON.stringify({ transaction: "<base64-serialized-signed-tx>" }))
```

The `transaction` field is a base64-encoded legacy Solana transaction that:
- Includes one SPL Token `Transfer` instruction from the payer to `PAYMENT_WALLET_ADDRESS`'s USDC ATA
- Is fully signed by the payer before sending

## Project structure

```
src/
  index.ts              Hono app + route definitions
  types.ts              Shared TypeScript types
  middleware/
    x402.ts             402 response builder, header parser
    verify.ts           Payment enforcement middleware
    proxy.ts            CoinMarketCap reverse proxy
  lib/
    solana.ts           Helius RPC client + on-chain tx verification
    kv.ts               KV helpers: replay prevention + rate limiting
wrangler.toml
test.ts                 End-to-end agent test script
```

## Setup

### 1. Install dependencies

```bash
npm install
```

### 2. Create KV namespaces

```bash
# Production namespaces
npx wrangler kv:namespace create USED_TX
npx wrangler kv:namespace create RATE_LIMIT

# Preview namespaces (for local dev)
npx wrangler kv:namespace create USED_TX --preview
npx wrangler kv:namespace create RATE_LIMIT --preview
```

Copy the IDs into `wrangler.toml`.

### 3. Set secrets

```bash
npx wrangler secret put HELIUS_API_KEY
npx wrangler secret put CMC_API_KEY
npx wrangler secret put PAYMENT_WALLET_ADDRESS
```

`USDC_MINT` is set as a plain `[vars]` value in `wrangler.toml` since it's a public constant (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`).

### 4. Configure the route

Edit `wrangler.toml` and set your Cloudflare zone for `x402jp.com`.

### 5. Deploy

```bash
npx wrangler deploy
```

### 6. Local development

```bash
npx wrangler dev
```

## Example curl flow

### Step 1 — Request without payment (get 402)

```bash
curl -i https://x402jp.com/v1/price/BTC
```

Response:
```json
HTTP/2 402
{
  "x402Version": 1,
  "price": "0.0005 USDC",
  "token": "USDC",
  "chain": "solana",
  "payTo": "YourWalletAddress...",
  "memo": "a3f1e89c2b4d...",
  "usdcAmount": 500,
  "usdcDecimals": 6
}
```

### Step 2 — Build and sign SPL Token Transfer (off-chain)

Using the `@solana/web3.js` / `@solana/spl-token` libraries, construct a `Transaction` with a single `Transfer` instruction:

```typescript
import { createTransferInstruction } from '@solana/spl-token';

const ix = createTransferInstruction(
  sourceAta,          // payer's USDC ATA
  destinationAta,     // payment wallet's USDC ATA
  payer.publicKey,    // authority
  500,                // usdcAmount from 402 body
);
const tx = new Transaction().add(ix);
tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
tx.feePayer = payer.publicKey;
tx.sign(payer);
const txBase64 = tx.serialize().toString('base64');
```

### Step 3 — Retry with X-PAYMENT header

```bash
PAYMENT=$(node -e "
  const tx = '<txBase64>';
  console.log(Buffer.from(JSON.stringify({ transaction: tx })).toString('base64'));
")

curl -i https://x402jp.com/v1/price/BTC \
  -H "X-PAYMENT: $PAYMENT"
```

Response:
```
HTTP/2 200
X-Payment-Signature: 5J7k...confirmed-tx-signature...
{ "data": { "BTC": { ... } } }
```

## Running the test script

The test script performs the full flow end-to-end:

```bash
export GATEWAY_URL=http://localhost:8787   # or https://x402jp.com
export HELIUS_API_KEY=your_key
export PAYER_SECRET_KEY='[1,2,3,...]'      # JSON array or base58

npx tsx test.ts
```

The payer keypair must hold:
- A small amount of SOL (for transaction fees, ~0.000005 SOL per tx)
- At least 0.0005 USDC in its associated token account

## Error responses

| Status | `error` field | Cause |
|---|---|---|
| 402 | — | No `X-PAYMENT` header |
| 400 | `invalid_payment` | Bad tx: wrong amount, wrong recipient, wrong mint, deserialization failure, rejected by network |
| 400 | `payment_already_used` | Transaction signature already seen (replay attack) |
| 429 | `rate_limit_exceeded` | >100 requests/hr from the same paying wallet |
| 502 | `upstream_error` | CoinMarketCap API returned an error |
| 502 | `upstream_unavailable` | CoinMarketCap unreachable |

## Security notes

- Transactions are verified **on-chain via Helius** before any proxying occurs — the worker never trusts client-side claims
- Used tx signatures are stored in KV with a 24-hour TTL to prevent replay attacks
- The memo field in the 402 response is informational; the actual replay prevention is keyed on the confirmed transaction signature (not the memo)
- Rate limiting is per paying wallet address (100 req/hr)
