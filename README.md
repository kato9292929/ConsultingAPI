# x402 Payment Gateway

> **Live demo:** [x402jp.com](https://x402jp.com) — x402 Inc. のコンサルティングビジネス向けライブデモ

A Cloudflare Worker that gates the CoinMarketCap API behind the [x402 payment protocol](https://x402.org), using USDC on Solana. Every API call requires an on-chain SPL Token Transfer; the worker verifies the transaction via Helius RPC before proxying upstream. No accounts, no API keys for clients — just pay and get data.

---

CoinMarketCap API の前段に置く Cloudflare Worker です。[x402 プロトコル](https://x402.org) を使い、Solana 上の USDC でリクエストごとに課金します。クライアントはアカウント登録不要 — USDC を送るだけでデータを取得できます。

---

## Endpoints / エンドポイント

| Route | Price | Upstream (CMC) |
|---|---|---|
| `GET /v1/price/:symbol` | $0.0005 USDC | `/v2/cryptocurrency/quotes/latest` |
| `GET /v1/listings` | $0.001 USDC | `/v1/cryptocurrency/listings/latest` |
| `GET /v1/global` | $0.0005 USDC | `/v1/global-metrics/quotes/latest` |
| `GET /health` | free / 無料 | — |

---

## Payment flow / 支払いフロー

```
Client                        Worker (x402jp.com)           Helius RPC / CMC
  │                                  │                              │
  │── GET /v1/price/BTC ────────────▶│                              │
  │◀── 402 { payTo, amount, memo } ──│                              │
  │                                  │                              │
  │  (クライアントがオフチェーンで     │                              │
  │   USDC SPL Transfer を署名)       │                              │
  │                                  │                              │
  │── GET /v1/price/BTC ────────────▶│                              │
  │   X-PAYMENT: <base64 payload>    │                              │
  │                                  │── verify tx (on-chain) ─────▶│
  │                                  │◀── confirmed signature ───────│
  │                                  │── proxy to CMC ─────────────▶│
  │◀── 200 { CMC data }  ────────────│◀── CMC response ──────────────│
```

### X-PAYMENT header format

```
X-PAYMENT: base64(JSON.stringify({ transaction: "<base64-serialized-signed-tx>" }))
```

`transaction` は送金先・金額・ミント全てが正しくセットされ、支払い者に署名済みの Solana レガシートランザクション（base64）です。

---

## Project structure / プロジェクト構成

```
src/
  index.ts              Hono app — ルート定義
  types.ts              共通 TypeScript 型定義
  middleware/
    x402.ts             402 レスポンスビルダー・ヘッダパーサー
    verify.ts           支払い強制ミドルウェア
    proxy.ts            CoinMarketCap リバースプロキシ
  lib/
    solana.ts           Helius RPC クライアント・オンチェーン検証
    kv.ts               KV ヘルパー（リプレイ防止・レート制限）
wrangler.toml
test.ts                 E2E テストスクリプト
README.md
```

---

## Setup / セットアップ

### 1. Install dependencies / 依存パッケージのインストール

```bash
npm install
```

### 2. Create KV namespaces / KV ネームスペースの作成

```bash
# 本番用
npx wrangler kv:namespace create USED_TX
npx wrangler kv:namespace create RATE_LIMIT

# ローカル開発用 (preview)
npx wrangler kv:namespace create USED_TX --preview
npx wrangler kv:namespace create RATE_LIMIT --preview
```

コマンド実行後に表示される ID を `wrangler.toml` の該当箇所に貼り付けてください。

```toml
[[kv_namespaces]]
binding = "USED_TX"
id = "ここに本番ID"
preview_id = "ここにpreview ID"

[[kv_namespaces]]
binding = "RATE_LIMIT"
id = "ここに本番ID"
preview_id = "ここにpreview ID"
```

### 3. Set secrets / シークレットの登録

```bash
npx wrangler secret put HELIUS_API_KEY        # Helius の API キー
npx wrangler secret put CMC_API_KEY           # CoinMarketCap Pro API キー
npx wrangler secret put PAYMENT_WALLET_ADDRESS # USDC を受け取る Solana ウォレットアドレス
```

`USDC_MINT` はパブリックな定数なので `wrangler.toml` の `[vars]` に直書きしています
(`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`)。

### 4. Configure the route / ルートの設定

`wrangler.toml` の `[route]` ブロックで Cloudflare 上のゾーンを指定します。
ゾーン ID を使う場合は `zone_name` を `zone_id` に置き換えてください。

```toml
[route]
pattern = "x402jp.com/*"
zone_id  = "Cloudflareダッシュボードのゾーンid"
```

### 5. Deploy / デプロイ

```bash
npx wrangler deploy
```

### 6. Local development / ローカル開発

```bash
npx wrangler dev
```

---

## Example curl flow / curl での動作確認

### Step 1 — 支払いなしでリクエスト → 402 を受け取る

```bash
curl -i https://x402jp.com/v1/price/BTC
```

```json
HTTP/2 402
content-type: application/json

{
  "x402Version": 1,
  "price": "0.0005 USDC",
  "token": "USDC",
  "chain": "solana",
  "payTo": "YourWalletAddress...",
  "memo": "a3f1e89c2b4d6f8a...",
  "usdcAmount": 500,
  "usdcDecimals": 6
}
```

### Step 2 — USDC Transfer トランザクションを構築・署名（オフチェーン）

```typescript
import { createTransferInstruction } from '@solana/spl-token';

const ix = createTransferInstruction(
  sourceAta,         // 支払い者の USDC ATA
  destinationAta,    // 受取ウォレットの USDC ATA
  payer.publicKey,   // 署名者
  500,               // 402 レスポンスの usdcAmount
);
const tx = new Transaction().add(ix);
tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
tx.feePayer = payer.publicKey;
tx.sign(payer);

const txBase64 = tx.serialize().toString('base64');
```

### Step 3 — X-PAYMENT ヘッダを付けて再リクエスト

```bash
PAYMENT=$(node -e "
  const tx = '<上記の txBase64>';
  process.stdout.write(Buffer.from(JSON.stringify({ transaction: tx })).toString('base64'));
")

curl -i https://x402jp.com/v1/price/BTC \
  -H "X-PAYMENT: $PAYMENT"
```

```
HTTP/2 200
content-type: application/json
x-payment-signature: 5J7kXx...確認済みtxシグネチャ...

{ "data": { "BTC": { "quote": { "USD": { "price": 67432.1, ... } } } } }
```

---

## Running the test script / テストスクリプトの実行

E2E テストスクリプトが全フローを自動実行します（キーペア生成 → 402 受信 → 署名 → 再リクエスト）。

```bash
export GATEWAY_URL=http://localhost:8787   # または https://x402jp.com
export HELIUS_API_KEY=your_key
export PAYER_SECRET_KEY='[1,2,3,...]'      # JSON 配列 または base58 文字列

npx tsx test.ts
```

テスト実行前に支払い用キーペアが以下を保持している必要があります:

- **SOL**: 少量（トランザクション手数料 約 0.000005 SOL/回）
- **USDC**: 少なくとも 0.001 USDC（テスト 1 回分）

---

## Error responses / エラーレスポンス

| Status | `error` | 原因 / Cause |
|---|---|---|
| `402` | — | `X-PAYMENT` ヘッダなし / No payment header |
| `400` | `invalid_payment` | 金額・宛先・ミント不一致、デシリアライズ失敗、ネットワーク拒否 |
| `400` | `payment_already_used` | 同じ tx シグネチャを再利用（リプレイ攻撃）|
| `429` | `rate_limit_exceeded` | 同一ウォレットから 100 req/hr 超過 |
| `502` | `upstream_error` | CoinMarketCap がエラーを返した |
| `502` | `upstream_unavailable` | CoinMarketCap に到達不能 |

---

## Security / セキュリティ設計

- **オンチェーン検証**: プロキシ前に Helius RPC でトランザクションをオンチェーン確認。クライアントの自己申告は一切信用しません。
- **リプレイ防止**: 確認済み tx シグネチャを KV に 24 時間保存。同じ署名の二重利用を検出。
- **二重支払い競合防止**: KV への書き込みはプロキシ呼び出しより先に行います。
- **レート制限**: オンチェーンの ATA 所有者アドレスを基準に 100 req/hr を強制（クライアント自己申告ではなくオンチェーンで検証済みのアドレスを使用）。
- **memo はあくまで参考値**: リプレイ防止のキーは memo ではなく確認済みの tx シグネチャです。

---

## Tech stack / 技術スタック

| Layer | Tech |
|---|---|
| Runtime | Cloudflare Workers (`nodejs_compat`) |
| Framework | [Hono.js](https://hono.dev) |
| Payment protocol | [x402](https://x402.org) |
| Blockchain | Solana mainnet — USDC SPL Token |
| RPC | [Helius](https://helius.dev) |
| Storage | Cloudflare KV |
| Upstream API | [CoinMarketCap Pro](https://coinmarketcap.com/api/) |
