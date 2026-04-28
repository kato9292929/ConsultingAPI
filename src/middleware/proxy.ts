import { Context } from 'hono';
import { Env, RouteConfig } from '../types';

const CMC_BASE = 'https://pro-api.coinmarketcap.com';

export async function proxyCmc(
  c: Context<{ Bindings: Env }>,
  route: RouteConfig
): Promise<Response> {
  // Forward original query params plus any route-defined defaults
  const incoming = new URL(c.req.url);
  const upstreamUrl = new URL(`${CMC_BASE}${route.cmcPath}`);

  for (const [key, val] of incoming.searchParams.entries()) {
    upstreamUrl.searchParams.set(key, val);
  }

  if (route.cmcParams) {
    for (const [key, val] of Object.entries(route.cmcParams)) {
      if (!upstreamUrl.searchParams.has(key)) {
        upstreamUrl.searchParams.set(key, val);
      }
    }
  }

  let upstream: Response;
  try {
    upstream = await fetch(upstreamUrl.toString(), {
      method: 'GET',
      headers: {
        'X-CMC_PRO_API_KEY': c.env.CMC_API_KEY,
        Accept: 'application/json',
      },
    });
  } catch (err) {
    console.error('CMC fetch error:', err);
    return c.json({ error: 'upstream_unavailable', detail: 'CoinMarketCap unreachable' }, 502);
  }

  if (!upstream.ok) {
    const body = await upstream.text().catch(() => '');
    console.error(`CMC returned ${upstream.status}: ${body}`);
    return c.json(
      { error: 'upstream_error', status: upstream.status, detail: body },
      502
    );
  }

  const data = await upstream.json();

  // Pass through X-Payment-Signature so clients can audit
  const sig = c.get('paymentSignature' as never) as string | undefined;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (sig) headers['X-Payment-Signature'] = sig;

  return new Response(JSON.stringify(data), { status: 200, headers });
}
