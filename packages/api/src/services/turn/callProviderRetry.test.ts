/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import { openRouterAdapter } from './provider/openRouterAdapter';
import { openRouterBound } from './provider/openRouterPolicy';
import { frameCarriesOutput, modelCall, type ModelCall } from './call';
import type { CounterStore } from './limiter';
import type { TurnDatabase } from './db';
vi.mock('../ownerAlerts/notify', () => ({ notifyOwner: vi.fn(async () => {}), OWNER_ALERT_TURN_BUDGET_MS: 2000 }));

/*
 * POSITIONING-FIX 2026-12-07 (Owner: 连接不稳定时应该自动续上，不用用户按重试): a connection that broke before any output is sent again
 * within the same turn, once the database has marked the broken attempt replaced (0553).
 */
const limits = { providerSlug: 'synthetic', contextTokens: 10000, promptUsdPerMillion: '2', completionUsdPerMillion: '10', requestUsd: '0' };
const identity = { provider: 'openrouter' as const, account: 'test', model: 'test/model', protocol: 'openrouter-chat-v1' as const,
  providerLimits: limits, outputLimit: 100, upperUsd: openRouterBound(limits, 100).upperUsd };
const call: ModelCall = { modelId: '10000000-0000-4000-8000-000000000001', identity, upperUsd: identity.upperUsd, multiplier: '6',
  concurrency: 4, pricing: { version: 'nominal-v1', pricingHash: 'a'.repeat(64), endpointTag: 'synthetic/exact',
    tiers: [{ minPromptTokens: 0, prompt: '2', completion: '10', request: '0' }], timeOfDay: [] } };
const plain = JSON.stringify({ model: identity.model, stream: false, store: false, messages: [{ role: 'user', content: 'hi' }],
  max_tokens: 100, provider: openRouterBound(limits, identity.outputLimit).routing });
const streamed = JSON.stringify({ ...JSON.parse(plain), stream: true, stream_options: { include_usage: true } });
const completion = (id: string) => JSON.stringify({ id, object: 'chat.completion', created: 1, model: identity.model,
  choices: [{ index: 0, message: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14, cost: '0.003' } });
const chunk = (id: string, delta: Record<string, unknown>, finish: string | null = null, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ id, model: identity.model, choices: [{ index: 0, delta, finish_reason: finish }], ...extra });
const frame = (data: string) => `data: ${data}\n\n`;
const sse = (id: string) => frame(chunk(id, { role: 'assistant', content: 'hel' })) + frame(chunk(id, { content: 'lo' }, 'stop'))
  + frame(chunk(id, {}, 'stop', { usage: { cost: 0.003, prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 } })) + 'data: [DONE]\n\n';
const quiet = { sessionTombstoned: false, accountErasing: false, voiceSourceRevoked: false };
const slots: CounterStore = { take: async () => 1, drop: async () => undefined };

function harness(supersede: (seq: number) => Promise<Record<string, unknown>> = async () => ({ superseded: true })) {
  const writes: Array<[string, Record<string, unknown>]> = [], waits: number[] = [];
  let seq = 0;
  const db = {
    begin: vi.fn(async (a: Record<string, unknown>) => { writes.push(['begin', a]); return { state: 'running', status: 'dispatched', ...quiet }; }),
    identity: vi.fn(async (a: Record<string, unknown>) => { writes.push(['identity', a]); return { status: 'identified' }; }),
    record: vi.fn(async (a: Record<string, unknown>) => { writes.push(['record', a]); return { status: a.status, creditsLow: false, ...quiet }; }),
    supersede: vi.fn(async (a: Record<string, unknown>) => { writes.push(['supersede', a]); return supersede(a.seq as number); }),
  } as unknown as TurnDatabase;
  return { writes, waits, deps: { db, slots, actorId: 'a', turnId: 1, nextSeq: () => ++seq, sleep: async (ms: number) => { waits.push(ms); } } };
}
const kinds = (writes: Array<[string, Record<string, unknown>]>) => writes.map(([k, a]) => k + (a.status ? ':' + a.status : ''));
const adapterFor = (transport: typeof fetch) => openRouterAdapter({ credential: async () => 'KEY', transport });
/** Serves the text, then ends (or, with breakAfter, fails the next read: the connection dropped after the text arrived). */
const sseResponse = (text: string, id: string, breakAfter = false) => {
  let sent = false;
  return new Response(new ReadableStream({ pull(controller) {
    if (!sent) { sent = true; controller.enqueue(new TextEncoder().encode(text)); return; }
    if (breakAfter) controller.error(new Error('connection reset')); else controller.close();
  } }), { headers: { 'content-type': 'text/event-stream', 'x-generation-id': id } });
};

describe('transient provider failures are sent again within the turn (Owner: 不用用户按重试)', () => {
  it.each([500, 502, 503, 504, 408])('a complete HTTP %s before any output is retried once and the answer is delivered', async status => {
    const h = harness();
    const transport = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: status, message: 'upstream unavailable' } }), { status }))
      .mockResolvedValueOnce(new Response(completion('gen-ok'), { headers: { 'x-generation-id': 'gen-ok' } }));
    const out = JSON.parse(await modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, plain));
    expect(out.choices[0].message.content).toBe('hello');
    expect(transport).toHaveBeenCalledTimes(2);
    // The failed attempt is marked replaced (the platform's, settled by recovery); the retry is a new row with the receipt.
    expect(kinds(h.writes)).toEqual(['begin', 'supersede', 'begin', 'identity', 'record:ok']);
    expect(h.writes[1]![1]).toMatchObject({ seq: 1 });
    expect(h.writes.filter(([k]) => k === 'begin').map(([, a]) => a.seq)).toEqual([1, 2]);
  });

  it('a 429 waits the rate-limit backoff (or its longer Retry-After) before the retry; one asking past the budget is not retried', async () => {
    const limited = (after: string) => new Response(JSON.stringify({ error: { code: 429, message: 'rate limited' } }),
      { status: 429, headers: { 'retry-after': after } });
    const h = harness();
    const transport = vi.fn().mockResolvedValueOnce(limited('2'))
      .mockResolvedValueOnce(new Response(completion('gen-ok'), { headers: { 'x-generation-id': 'gen-ok' } }));
    await modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, plain);
    expect(h.waits).toEqual([5000]);
    expect(transport).toHaveBeenCalledTimes(2);

    const slow = harness(), once = vi.fn().mockResolvedValue(limited('60'));
    await expect(modelCall({ ...slow.deps, adapter: adapterFor(once) }, call, plain)).rejects.toThrow('TURN_CALL_UNKNOWN');
    expect(once).toHaveBeenCalledTimes(1);
  });

  it('a stream that broke before its first output frame is retried; the user sees only the retry\'s text', async () => {
    const h = harness(), shown: string[] = [];
    const transport = vi.fn()
      .mockResolvedValueOnce(sseResponse(': OPENROUTER PROCESSING\n\n' + frame(chunk('gen-a', { role: 'assistant', content: '' })), 'gen-a', true))
      .mockResolvedValueOnce(sseResponse(sse('gen-b'), 'gen-b'));
    const out = JSON.parse(await modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, streamed, c => shown.push(c)));
    expect(out.choices[0].message.content).toBe('hello');
    expect(transport).toHaveBeenCalledTimes(2);
    expect(kinds(h.writes)).toEqual(['begin', 'identity', 'supersede', 'begin', 'identity', 'record:ok']);
    expect(h.writes.at(-1)![1]).toMatchObject({ seq: 2, providerId: 'gen-b' });
    expect(shown.filter(frameCarriesOutput).every(c => c.includes('gen-b'))).toBe(true);
  });

  it('a streamed request whose connection failed before any response is retried; a timeout is not', async () => {
    const h = harness();
    const transport = vi.fn().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(sseResponse(sse('gen-c'), 'gen-c'));
    await modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, streamed);
    expect(transport).toHaveBeenCalledTimes(2);

    const timed = harness(), timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    const once = vi.fn().mockRejectedValue(timeout);
    await expect(modelCall({ ...timed.deps, adapter: adapterFor(once) }, call, streamed)).rejects.toThrow('TURN_CALL_UNKNOWN');
    expect(once).toHaveBeenCalledTimes(1);
  });

  // CI sim provider-deadline-headers: headers arrived, then nothing until the turn's 240 s deadline. The time budget is spent, so
  // the attempt stays the user's unknown call (frozen until recovery), never replaced and sent again.
  it('a stream whose read the turn\'s deadline ended (headers, then silence) is not retried', async () => {
    const h = harness();
    const observation = { httpStatus: 200, stream: true, complete: false, transportIssue: 'body_timeout', rawBody: '',
      sourceHash: 'e'.repeat(64), observedByteLength: 0 };
    const send = vi.fn(async () => observation);
    const adapter = { prepareDispatch: vi.fn(async () => send) } as never;
    await expect(modelCall({ ...h.deps, adapter }, call, streamed)).rejects.toThrow('TURN_CALL_UNKNOWN');
    expect(send).toHaveBeenCalledTimes(1);
    expect(kinds(h.writes)).toEqual(['begin']);
  });

  it('gives up after three attempts in all', async () => {
    const h = harness();
    const transport = vi.fn(async () => new Response(JSON.stringify({ error: { code: 503, message: 'down' } }), { status: 503 }));
    await expect(modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, plain)).rejects.toThrow('TURN_CALL_UNKNOWN');
    expect(transport).toHaveBeenCalledTimes(3);
    expect(h.waits).toEqual([500, 1000]);
  });
});

// POSITIONING-FIX 2026-12-07, staging turns 7008-7019 (OpenRouter Logs: Final Provider Anthropic, Key Type BYOK, upstream 429, one
// attempt, no fallback): the Owner's own Anthropic key was rate limited and OpenRouter answered 402. That 402 is momentary.
describe('a 402 that is the upstream provider\'s rate limit (BYOK) is waited out and sent again', () => {
  const upstream = (detail: Record<string, unknown>) => JSON.stringify({ user_id: 'synthetic-user', error: { code: 402,
    message: 'Provider returned error', metadata: { provider_name: 'Anthropic', ...detail } } });
  const anthropic429 = upstream({ raw: JSON.stringify({ type: 'error', error: { type: 'rate_limit_error',
    message: 'This request would exceed the rate limit for your organization of 50,000 input tokens per minute.' } }) });
  const ok = () => new Response(completion('gen-ok'), { headers: { 'x-generation-id': 'gen-ok' } });
  const refused = (body: string, headers: Record<string, string> = {}) =>
    new Response(body, { status: 402, headers: { 'x-generation-id': 'gen-402', ...headers } });

  it.each([['an Anthropic rate_limit_error', anthropic429], ['provider_code 429', upstream({ provider_code: '429' })],
    ['an overloaded upstream', upstream({ raw: '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}' })]])(
    '%s: recorded free, waited 5 s, sent again and delivered, with the page told it is retrying', async (_, body) => {
    const h = harness(), shown: string[] = [];
    const transport = vi.fn().mockResolvedValueOnce(refused(body)).mockResolvedValueOnce(ok());
    const out = JSON.parse(await modelCall({ ...h.deps, onRetry: s => shown.push(s), adapter: adapterFor(transport) }, call, plain));
    expect(out.choices[0].message.content).toBe('hello');
    // Certainly free and not counted against the call limit: no supersede needed.
    expect(kinds(h.writes)).toEqual(['begin', 'record:no_charge_402', 'begin', 'identity', 'record:ok']);
    expect(h.writes[1]![1]).toMatchObject({ seq: 1, actualUsd: null, nominalUsd: null });
    expect(JSON.parse(String(h.writes[1]![1].raw)).providerError.metadata.provider_name).toBe('Anthropic');
    expect(h.waits).toEqual([5000]);
    expect(shown).toEqual(['retrying', 'recovered']);
  });

  it('waits 5 s then 15 s (at most 30 s in all) and then ends busy, refunded, never unknown', async () => {
    const h = harness(), shown: string[] = [];
    const transport = vi.fn(async () => refused(anthropic429));
    await expect(modelCall({ ...h.deps, onRetry: s => shown.push(s), adapter: adapterFor(transport) }, call, plain))
      .rejects.toThrow('TURN_PROVIDER_BUSY');
    expect(transport).toHaveBeenCalledTimes(3);
    expect(h.waits).toEqual([5000, 15000]);
    expect(kinds(h.writes)).toEqual(['begin', 'record:no_charge_402', 'begin', 'record:no_charge_402', 'begin', 'record:no_charge_402']);
    expect(shown).toEqual(['retrying', 'retrying']);
  });

  it('honours a longer Retry-After within the 30 s budget, and does not wait past it', async () => {
    const h = harness();
    const transport = vi.fn().mockResolvedValueOnce(refused(anthropic429, { 'retry-after': '20' })).mockResolvedValueOnce(ok());
    await modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, plain);
    expect(h.waits).toEqual([20000]);
    const late = harness(), once = vi.fn(async () => refused(anthropic429, { 'retry-after': '45' }));
    await expect(modelCall({ ...late.deps, adapter: adapterFor(once) }, call, plain)).rejects.toThrow('TURN_PROVIDER_BUSY');
    expect(once).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['OpenRouter credits', JSON.stringify({ error: { code: 402, message: 'Insufficient credits. Too many requests in flight? No: add credits.',
      metadata: { limit_source: 'openrouter_credits', reason: 'weight_exceeds_budget', remedy_hint: 'add credits' } } })],
    ['a key limit', JSON.stringify({ error: { code: 402, message: 'Key limit exceeded', metadata: { limit_source: 'openrouter_key_limit' } } })],
    ['an unreadable cause', JSON.stringify({ error: { code: 402, message: 'Payment required' } })],
  ])('%s still ends the turn at once with no charge (TURN_PROVIDER_402)', async (_, body) => {
    const h = harness();
    const transport = vi.fn(async () => refused(body));
    await expect(modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, plain)).rejects.toThrow('TURN_PROVIDER_402');
    expect(transport).toHaveBeenCalledTimes(1);
    expect(kinds(h.writes)).toEqual(['begin', 'record:no_charge_402']);
  });

  it('a caller that opts out (Fusion columns) ends busy at once', async () => {
    const h = harness();
    const transport = vi.fn(async () => refused(anthropic429));
    await expect(modelCall({ ...h.deps, retryTransient: false, adapter: adapterFor(transport) }, call, plain)).rejects.toThrow('TURN_PROVIDER_BUSY');
    expect(transport).toHaveBeenCalledTimes(1);
  });
});

describe('what is never sent again', () => {
  it('a stream that broke after output reached the user (the shown part is saved by the caller instead)', async () => {
    const h = harness(), shown: string[] = [];
    const transport = vi.fn(async () => sseResponse(frame(chunk('gen-d', { role: 'assistant', content: '你好' })), 'gen-d', true));
    await expect(modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, streamed, c => shown.push(c)))
      .rejects.toThrow('TURN_CALL_UNKNOWN');
    expect(transport).toHaveBeenCalledTimes(1);
    expect(shown).toHaveLength(1);
  });

  it('a non-streamed answer that broke mid-body (its generation may have run in full)', async () => {
    const h = harness();
    const transport = vi.fn(async () => new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode('{"id":"gen-e","choi')); controller.error(new Error('connection lost'));
    } }), { headers: { 'x-generation-id': 'gen-e' } }));
    await expect(modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, plain)).rejects.toThrow('TURN_CALL_UNKNOWN');
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it.each([400, 401, 403, 404, 422])('a definite HTTP %s refusal', async status => {
    const h = harness();
    const transport = vi.fn(async () => new Response(JSON.stringify({ error: { code: status, message: 'refused' } }), { status }));
    await expect(modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, plain)).rejects.toThrow('TURN_CALL_UNKNOWN');
    expect(transport).toHaveBeenCalledTimes(1);
  });
});

it('a caller that opts out (Fusion columns) is never sent again on a transient failure', async () => {
  const h = harness();
  const transport = vi.fn(async () => new Response(JSON.stringify({ error: { code: 503, message: 'down' } }), { status: 503 }));
  await expect(modelCall({ ...h.deps, retryTransient: false, adapter: adapterFor(transport) }, call, plain)).rejects.toThrow('TURN_CALL_UNKNOWN');
  expect(transport).toHaveBeenCalledTimes(1);
});

describe('the database decides whether a broken attempt may be replaced (0553)', () => {
  const down = () => new Response(JSON.stringify({ error: { code: 503, message: 'down' } }), { status: 503 });
  it('a refusal (limit reached, turn no longer running) ends the call unknown, as before, with nothing sent again', async () => {
    const h = harness(async () => ({ superseded: false, reason: 'limit' })), transport = vi.fn(async () => down());
    await expect(modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, plain)).rejects.toThrow('TURN_CALL_UNKNOWN');
    expect(transport).toHaveBeenCalledTimes(1);
    expect(kinds(h.writes)).toEqual(['begin', 'supersede']);
  });
  it('a database without the function (old schema) or an error: no retry', async () => {
    const h = harness(async () => { throw new Error('function turn_call_supersede does not exist'); }), transport = vi.fn(async () => down());
    await expect(modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, plain)).rejects.toThrow('TURN_CALL_UNKNOWN');
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it('allows the second retry and stops at the third refusal', async () => {
    let n = 0;
    const h = harness(async () => ({ superseded: ++n <= 1 })), transport = vi.fn(async () => down());
    await expect(modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, plain)).rejects.toThrow('TURN_CALL_UNKNOWN');
    expect(transport).toHaveBeenCalledTimes(2);
    expect(kinds(h.writes)).toEqual(['begin', 'supersede', 'begin', 'supersede']);
  });
});
