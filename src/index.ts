import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { Env } from './types';
import { requirePayment } from './middleware/verify';
import { proxyCmc } from './middleware/proxy';

const app = new Hono<{ Bindings: Env }>();

app.use('*', cors());

// Health check — free, no payment required
app.get('/health', (c) => c.json({ status: 'ok', version: 1 }));

// GET /v1/price/:symbol  — $0.0005 USDC
app.get('/v1/price/:symbol', requirePayment(0.0005), async (c) => {
  const symbol = (c.req.param('symbol') ?? '').toUpperCase();
  return proxyCmc(c, {
    cmcPath: '/v2/cryptocurrency/quotes/latest',
    price: 0.0005,
    cmcParams: { symbol },
  });
});

// GET /v1/listings  — $0.001 USDC
app.get('/v1/listings', requirePayment(0.001), async (c) => {
  return proxyCmc(c, {
    cmcPath: '/v1/cryptocurrency/listings/latest',
    price: 0.001,
    cmcParams: { limit: '100', sort: 'market_cap' },
  });
});

// GET /v1/global  — $0.0005 USDC
app.get('/v1/global', requirePayment(0.0005), async (c) => {
  return proxyCmc(c, {
    cmcPath: '/v1/global-metrics/quotes/latest',
    price: 0.0005,
  });
});

// 404 for anything else
app.notFound((c) =>
  c.json(
    {
      error: 'not_found',
      routes: [
        'GET /v1/price/:symbol',
        'GET /v1/listings',
        'GET /v1/global',
      ],
    },
    404
  )
);

export default app;
