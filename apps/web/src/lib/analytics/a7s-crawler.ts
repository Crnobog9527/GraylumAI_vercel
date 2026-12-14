/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */

import { isPublicStatsPath } from './routes';

/**
 * ANALYTICS-A7S (Owner 2026-12-14, replaces pvuv.ai's crawler report): AI assistants and search crawlers fetch the HTML and
 * leave without running scripts, so the browser tracker never sees them. The proxy reports each such page fetch to A7s
 * (`POST https://a7s.ai/api/collect`, A7s's Next.js template from https://a7s.ai/docs/server-side.md). Fire-and-forget: it
 * runs after the response (`waitUntil`), is time-boxed to five seconds and never fails or delays a page. Off without
 * `A7S_SECRET_KEY` (server environment only; never logged). Edge-safe: no Node-only imports (it runs in the proxy).
 * Privacy: the page address goes without its query or fragment, the referrer as its origin, and logged-in, money, sensitive,
 * email- or token-like paths never leave (the same page rule as the browser tracker).
 */
// A7s's AUTOMATED pattern, word for word, split only to keep lines short.
export const AUTOMATED = new RegExp([
  'bot|crawl|spider|slurp|scrap|fetch|preview|headless|python|curl|wget|http-?client|okhttp|axios|undici|go-http|java\\/',
  'ChatGPT|OpenAI|Claude|Anthropic|Perplexity|GoogleOther|Bytespider|meta-external|Mistral|cohere|DeepSeek',
].join('|'), 'i');
const ASSET = /\.(?:js|mjs|css|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|mp4|webm)$/i;
const COLLECT_URL = 'https://a7s.ai/api/collect';
const TIMEOUT_MS = 5000;

/** A page fetch by an automated client: GET or HEAD, a public page path (not /api, not /_next, not an asset). */
export function isCrawlerPageHit(method: string, pathname: string, userAgent: string | null | undefined): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  if (!userAgent || !AUTOMATED.test(userAgent)) return false;
  if (pathname.startsWith('/api/') || pathname === '/api' || pathname.startsWith('/_') || ASSET.test(pathname)) return false;
  let decoded = pathname;
  try { decoded = decodeURIComponent(pathname); } catch { return false; }
  return isPublicStatsPath(decoded);
}

function referrerOrigin(referer: string | null): string {
  if (!referer) return '';
  try {
    const url = new URL(referer);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : '';
  } catch {
    return '';
  }
}

type HitInput = { method: string; origin: string; pathname: string; userAgent: string | null; ip: string | null; referer: string | null };
type Env = Record<string, string | undefined>;

/** The request to send for a crawler hit, or null when it is not one, the client address is unknown or no key is set. */
export function crawlerHitRequest(input: HitInput, env: Env = process.env, now = Date.now()): { url: string; init: RequestInit } | null {
  const key = env.A7S_SECRET_KEY?.trim();
  if (!key || !input.ip) return null;
  if (!isCrawlerPageHit(input.method, input.pathname, input.userAgent)) return null;
  return {
    url: COLLECT_URL,
    init: {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: [{
        t: Math.floor(now / 1000),
        u: `${input.origin}${input.pathname}`,
        ua: input.userAgent,
        ip: input.ip,
        r: referrerOrigin(input.referer),
        st: 0, // the page has not been rendered yet
      }] }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
  };
}

type Waiter = { waitUntil: (promise: Promise<unknown>) => void };

/** Reports the hit after the response; nothing is awaited by the caller and errors are swallowed. */
export function reportCrawlerHit(
  request: { method: string; nextUrl: { origin: string; pathname: string }; headers: Headers },
  event: Waiter | undefined,
  deps: { env?: Env; fetch?: typeof fetch } = {},
): boolean {
  try {
    // Vercel sets x-forwarded-for to the client's address (A7s's Next.js template); unknown = not reported.
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || null;
    const prepared = crawlerHitRequest({ method: request.method, origin: request.nextUrl.origin, pathname: request.nextUrl.pathname,
      userAgent: request.headers.get('user-agent'), ip, referer: request.headers.get('referer') }, deps.env);
    if (!prepared || !event) return false;
    event.waitUntil((deps.fetch ?? fetch)(prepared.url, prepared.init).catch(() => undefined));
    return true;
  } catch {
    return false;
  }
}
