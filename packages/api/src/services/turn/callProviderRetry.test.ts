/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import { openRouterAdapter } from './provider/openRouterAdapter';
import { openRouterBound } from './provider/openRouterPolicy';
import { frameCarriesOutput, modelCall, type ModelCall } from './call';
import type { CounterStore } from './limiter';
import type { TurnDatabase } from './db';
import { logger } from '../../lib/logger';
vi.mock('../ownerAlerts/notify', () => ({ notifyOwner: vi.fn(async () => {}), OWNER_ALERT_TURN_BUDGET_MS: 2000 }));

/*
 * POSITIONING-FIX 2026-12-07 (staging turns 7008-7019, admin01): a provider 402 was left "unknown" and the page asked for a retry
 * that could never succeed; and a connection that broke before any output made the user press 重试 themself.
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

function harness() {
  const writes: Array<[string, Record<string, unknown>]> = [], waits: number[] = [];
  let seq = 0;
  const db = {
    begin: vi.fn(async (a: Record<string, unknown>) => { writes.push(['begin', a]); return { state: 'running', status: 'dispatched', ...quiet }; }),
    identity: vi.fn(async (a: Record<string, unknown>) => { writes.push(['identity', a]); return { status: 'identified' }; }),
    record: vi.fn(async (a: Record<string, unknown>) => { writes.push(['record', a]); return { status: a.status, creditsLow: false, ...quiet }; }),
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

describe('a provider 402 is a refusal, never an unknown call', () => {
  // The shape OpenRouter sends for a key over its credit limit: user_id beside the error, metadata without limit_source.
  const keyLimit = JSON.stringify({ error: { code: 402, message: 'This request requires more credits, or fewer max_tokens. You requested up to 100 '
    + 'tokens, but can only afford 0. To increase, visit https://openrouter.ai/settings/keys and create a key with a higher total limit',
  metadata: { provider_name: null, reason: 'key_limit_exceeded', synthetic_detail: { scope: 'key' } } }, user_id: 'synthetic-user' });

  it('a streamed request answered 402 after a generation id was seen settles as no charge and stops with TURN_PROVIDER_402', async () => {
    const h = harness(), warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const transport = vi.fn(async () => new Response(keyLimit, { status: 402, headers: { 'x-generation-id': 'gen-402' } }));
    const failure = await modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, streamed).catch(e => e);
    const unknown = warn.mock.calls.some(([, label]) => label === 'turn_call_unknown');
    warn.mockRestore();
    expect(failure.code).toBe('TURN_PROVIDER_402');
    expect(kinds(h.writes)).toEqual(['begin', 'record:no_charge_402']);
    expect(h.writes[1]![1]).toMatchObject({ actualUsd: null, nominalUsd: null, providerId: 'gen-402' });
    expect(unknown).toBe(false);
    // A definite refusal is never sent again.
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('a 402 body that carries any generation evidence is still not taken as a refusal', async () => {
    const h = harness();
    const body = JSON.stringify({ ...JSON.parse(keyLimit), usage: { cost: 0 } });
    const transport = vi.fn(async () => new Response(body, { status: 402 }));
    await expect(modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, plain)).rejects.toThrow('TURN_CALL_UNKNOWN');
    expect(transport).toHaveBeenCalledTimes(1);
  });
});

describe('transient provider failures are sent again within the turn (Owner: 不用用户按重试)', () => {
  it.each([500, 502, 503, 504, 408])('a complete HTTP %s before any output is retried once and the answer is delivered', async status => {
    const h = harness();
    const transport = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: status, message: 'upstream unavailable' } }), { status }))
      .mockResolvedValueOnce(new Response(completion('gen-ok'), { headers: { 'x-generation-id': 'gen-ok' } }));
    const out = JSON.parse(await modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, plain));
    expect(out.choices[0].message.content).toBe('hello');
    expect(transport).toHaveBeenCalledTimes(2);
    // The failed attempt keeps its row (turn_close marks it unknown, recovery settles it); the retry is a new row with the receipt.
    expect(kinds(h.writes)).toEqual(['begin', 'begin', 'identity', 'record:ok']);
    expect(h.writes.filter(([k]) => k === 'begin').map(([, a]) => a.seq)).toEqual([1, 2]);
  });

  it('a 429 waits its Retry-After before the retry; one asking for longer than a few seconds is not retried', async () => {
    const limited = (after: string) => new Response(JSON.stringify({ error: { code: 429, message: 'rate limited' } }),
      { status: 429, headers: { 'retry-after': after } });
    const h = harness();
    const transport = vi.fn().mockResolvedValueOnce(limited('2'))
      .mockResolvedValueOnce(new Response(completion('gen-ok'), { headers: { 'x-generation-id': 'gen-ok' } }));
    await modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, plain);
    expect(h.waits).toEqual([2000]);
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
    expect(kinds(h.writes)).toEqual(['begin', 'identity', 'begin', 'identity', 'record:ok']);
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

  it('gives up after three attempts in all', async () => {
    const h = harness();
    const transport = vi.fn(async () => new Response(JSON.stringify({ error: { code: 503, message: 'down' } }), { status: 503 }));
    await expect(modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, plain)).rejects.toThrow('TURN_CALL_UNKNOWN');
    expect(transport).toHaveBeenCalledTimes(3);
    expect(h.waits).toEqual([500, 1000]);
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
