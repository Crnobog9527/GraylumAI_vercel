import { describe, expect, it, vi } from 'vitest';
import { crawlerHitRequest, isCrawlerPageHit, reportCrawlerHit } from './a7s-crawler';

const env = { A7S_SECRET_KEY: 'a7s_sk_test_value' };
const GPT = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot';
const ORIGIN = 'https://www.graylum.com';
const hit = (over: Partial<Parameters<typeof crawlerHitRequest>[0]> = {}) => ({
  method: 'GET', origin: ORIGIN, pathname: '/blog/post', userAgent: GPT, ip: '20.171.1.2', referer: null, ...over,
});

describe('A7s crawler detection (ANALYTICS-A7S)', () => {
  it.each([
    'Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)',
    'Mozilla/5.0 (compatible; OAI-SearchBot/1.0)',
    'Perplexity-User/1.0', 'Mozilla/5.0 (compatible; PerplexityBot/1.0)',
    'Mozilla/5.0 (compatible; ClaudeBot/1.0)', 'Claude-User/1.0',
    'Mozilla/5.0 (compatible; bingbot/2.0)', 'Mozilla/5.0 (compatible; Googlebot/2.1)', GPT,
  ])('recognises %s', ua => {
    expect(isCrawlerPageHit('GET', '/pricing', ua)).toBe(true);
  });

  it('never reports logged-in, sensitive, email-like or token-like paths (decoded before checking)', () => {
    for (const path of ['/app', '/app/positioning/abc', '/admin/users', '/auth/callback', '/reset-password', '/verify-email',
      '/%61pp/positioning', '/blog/me%40example.com', '/blog/me@example.com', '/share/0123456789abcdef0123456789abcdef0123', '/bad%']) {
      expect(isCrawlerPageHit('GET', path, GPT), path).toBe(false);
    }
    expect(crawlerHitRequest(hit({ pathname: '/app/x' }), env)).toBeNull();
  });

  it('ignores ordinary browsers, non-page paths and other methods', () => {
    expect(isCrawlerPageHit('GET', '/pricing', 'Mozilla/5.0 (Macintosh) Safari/605.1.15')).toBe(false);
    expect(isCrawlerPageHit('GET', '/pricing', null)).toBe(false);
    expect(isCrawlerPageHit('POST', '/pricing', GPT)).toBe(false);
    expect(isCrawlerPageHit('GET', '/api/trpc/x', GPT)).toBe(false);
    expect(isCrawlerPageHit('GET', '/_next/data/x.json', GPT)).toBe(false);
    expect(isCrawlerPageHit('GET', '/logo.png', GPT)).toBe(false);
    expect(isCrawlerPageHit('GET', '/llms.txt', GPT)).toBe(true);
    expect(isCrawlerPageHit('GET', '/robots.txt', GPT)).toBe(true);
    expect(isCrawlerPageHit('HEAD', '/blog/post', GPT)).toBe(true);
  });
});

describe('A7s crawler hit report', () => {
  it('builds the collect request: page without query, referrer origin, client address, secret key from the environment', () => {
    const prepared = crawlerHitRequest(hit({ referer: 'https://chatgpt.com/c/abc?x=1' }), env, 1_700_000_000_000)!;
    expect(prepared.url).toBe('https://a7s.ai/api/collect');
    expect((prepared.init.headers as Record<string, string>).Authorization).toBe('Bearer a7s_sk_test_value');
    expect(JSON.parse(prepared.init.body as string)).toEqual({ events: [{
      t: 1_700_000_000, u: `${ORIGIN}/blog/post`, ua: GPT, ip: '20.171.1.2', r: 'https://chatgpt.com', st: 0,
    }] });
  });

  it('is off without the secret key or without a client address', () => {
    expect(crawlerHitRequest(hit(), {})).toBeNull();
    expect(crawlerHitRequest(hit({ ip: null }), env)).toBeNull();
  });

  it('is handed to waitUntil and never awaited; a failing request is swallowed', async () => {
    const waitUntil = vi.fn();
    const fetch = vi.fn().mockRejectedValue(new Error('down'));
    const request = { method: 'GET', nextUrl: { origin: ORIGIN, pathname: '/pricing' },
      headers: new Headers({ 'user-agent': GPT, 'x-forwarded-for': '20.171.1.2, 10.0.0.1' }) };
    expect(reportCrawlerHit(request, { waitUntil }, { env, fetch })).toBe(true);
    expect(waitUntil).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetch.mock.calls[0][1].body).events[0].ip).toBe('20.171.1.2');
    await expect(waitUntil.mock.calls[0][0]).resolves.toBeUndefined();
  });

  it('reports nothing for a person, or when the host gives no waitUntil', () => {
    const waitUntil = vi.fn();
    const headers = new Headers({ 'user-agent': 'Mozilla/5.0 Safari', 'x-forwarded-for': '20.171.1.2' });
    expect(reportCrawlerHit({ method: 'GET', nextUrl: { origin: ORIGIN, pathname: '/pricing' }, headers }, { waitUntil }, { env })).toBe(false);
    const bot = { method: 'GET', nextUrl: { origin: ORIGIN, pathname: '/pricing' }, headers: new Headers({ 'user-agent': GPT, 'x-forwarded-for': '20.171.1.2' }) };
    expect(reportCrawlerHit(bot, undefined, { env })).toBe(false);
    expect(waitUntil).not.toHaveBeenCalled();
  });
});
