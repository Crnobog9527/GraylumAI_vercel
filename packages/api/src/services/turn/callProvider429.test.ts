/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { openRouterAdapter } from './provider/openRouterAdapter';
import { openRouterBound } from './provider/openRouterPolicy';
import { modelCall, type ModelCall } from './call';
import type { CounterStore } from './limiter';
import type { TurnDatabase } from './db';
vi.mock('../ownerAlerts/notify', () => ({ notifyOwner: vi.fn(async () => {}), OWNER_ALERT_TURN_BUDGET_MS: 2000 }));

/*
 * BILL-ACTUAL, Owner 2026-12-08 ("现在就修"): staging turn 7087 got three complete 429s from OpenRouter (the Owner's own Anthropic key
 * rate limited, 532 bytes each, a generation id on each). Each was left unknown, so the turn's 150-credit freeze waited a day for
 * the cost lookup. A complete 429 refusal is now settled free at once (no_charge_402, as a 402); what is truly uncertain (a broken
 * response, a body that is not the refusal envelope, no generation id) still waits for the lookup.
 */
const limits = { providerSlug: 'synthetic', contextTokens: 10000, promptUsdPerMillion: '2', completionUsdPerMillion: '10', requestUsd: '0' };
const identity = { provider: 'openrouter' as const, account: 'test', model: 'test/model', protocol: 'openrouter-chat-v1' as const,
  providerLimits: limits, outputLimit: 100, upperUsd: openRouterBound(limits, 100).upperUsd };
const call: ModelCall = { modelId: '10000000-0000-4000-8000-000000000001', identity, upperUsd: identity.upperUsd, multiplier: '6',
  concurrency: 4, pricing: { version: 'nominal-v1', pricingHash: 'a'.repeat(64), endpointTag: 'synthetic/exact',
    tiers: [{ minPromptTokens: 0, prompt: '2', completion: '10', request: '0' }], timeOfDay: [] } };
const plain = JSON.stringify({ model: identity.model, stream: false, store: false, messages: [{ role: 'user', content: 'hi' }],
  max_tokens: 100, provider: openRouterBound(limits, identity.outputLimit).routing });
const completion = (id: string) => JSON.stringify({ id, object: 'chat.completion', created: 1, model: identity.model,
  choices: [{ index: 0, message: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14, cost: '0.003' } });
const quiet = { sessionTombstoned: false, accountErasing: false, voiceSourceRevoked: false };
const slots: CounterStore = { take: async () => 1, drop: async () => undefined };

function harness() {
  const writes: Array<[string, Record<string, unknown>]> = [], waits: number[] = [];
  let seq = 0;
  const db = {
    begin: vi.fn(async (a: Record<string, unknown>) => { writes.push(['begin', a]); return { state: 'running', status: 'dispatched', ...quiet }; }),
    identity: vi.fn(async (a: Record<string, unknown>) => { writes.push(['identity', a]); return { status: 'identified' }; }),
    record: vi.fn(async (a: Record<string, unknown>) => { writes.push(['record', a]); return { status: a.status, creditsLow: false, ...quiet }; }),
    supersede: vi.fn(async (a: Record<string, unknown>) => { writes.push(['supersede', a]); return { superseded: true }; }),
  } as unknown as TurnDatabase;
  return { writes, waits, deps: { db, slots, actorId: 'a', turnId: 1, nextSeq: () => ++seq, sleep: async (ms: number) => { waits.push(ms); } } };
}
const kinds = (writes: Array<[string, Record<string, unknown>]>) => writes.map(([k, a]) => k + (a.status ? ':' + a.status : ''))
  .filter(kind => kind !== 'identity');
const adapterFor = (transport: typeof fetch) => openRouterAdapter({ credential: async () => 'KEY', transport });

/** OpenRouter's 429 as staging turn 7087 got it (BYOK upstream rate limit), with a synthetic user id. */
const refusal = JSON.stringify({ error: { code: 429, message: 'Provider returned error', metadata: { provider_name: 'Anthropic',
  limit_source: 'upstream_provider_account', remedy_hint: 'The provider rate-limited your own key.',
  raw: JSON.stringify({ error: { type: 'rate_limit_error', message: 'Type 2b rate limited. Please try again later.' } }) } },
  user_id: 'synthetic-user' });
let generation = 0;
const limited = (body = refusal, headers: Record<string, string> = {}) =>
  new Response(body, { status: 429, headers: { 'x-generation-id': `gen-429-${++generation}`, ...headers } });
const ok = () => new Response(completion('gen-ok'), { headers: { 'x-generation-id': 'gen-ok' } });

describe('a complete 429 refusal is settled free at once (Owner 2026-12-08)', () => {
  it('normal: recorded free under its generation id, never left unknown or replaced, waited out, sent again and delivered', async () => {
    const h = harness(), shown: string[] = [];
    const transport = vi.fn().mockResolvedValueOnce(limited()).mockResolvedValueOnce(ok());
    const out = JSON.parse(await modelCall({ ...h.deps, onRetry: s => shown.push(s), adapter: adapterFor(transport) }, call, plain));
    expect(out.choices[0].message.content).toBe('hello');
    expect(kinds(h.writes)).toEqual(['begin', 'record:no_charge_402', 'begin', 'record:ok']);
    const free = h.writes.find(([k, a]) => k === 'record' && a.status === 'no_charge_402')![1];
    expect(free).toMatchObject({ seq: 1, nominalUsd: null, actualUsd: null, providerId: expect.stringMatching(/^gen-429-/) });
    // The receipt is the refusal's own bytes, as an ok receipt's is.
    expect(free.payloadHash).toBe(createHash('sha256').update(refusal).digest('hex'));
    expect(JSON.parse(String(free.raw)).providerError).toMatchObject({ httpStatus: 429,
      metadata: { limit_source: 'upstream_provider_account' } });
    expect(h.waits).toEqual([5000]);
    expect(shown).toEqual(['retrying', 'recovered']);
  });

  it('repeated: three refusals are three free receipts, one per attempt, and the turn ends busy (refunded), never unknown', async () => {
    const h = harness();
    const transport = vi.fn(async () => limited());
    await expect(modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, plain)).rejects.toThrow('TURN_PROVIDER_BUSY');
    expect(transport).toHaveBeenCalledTimes(3);
    expect(h.waits).toEqual([5000, 15000]);
    expect(kinds(h.writes)).toEqual(['begin', 'record:no_charge_402', 'begin', 'record:no_charge_402', 'begin', 'record:no_charge_402']);
    // Each attempt's own row, recorded once: no seq is written twice and none is marked replaced.
    const seqs = h.writes.filter(([k]) => k === 'record').map(([, a]) => a.seq);
    expect(seqs).toEqual([1, 2, 3]);
  });

  it('a Retry-After past the wait budget, or a caller that does not retry, ends busy at once with the one free receipt', async () => {
    const late = harness(), once = vi.fn(async () => limited(refusal, { 'retry-after': '45' }));
    await expect(modelCall({ ...late.deps, adapter: adapterFor(once) }, call, plain)).rejects.toThrow('TURN_PROVIDER_BUSY');
    expect(once).toHaveBeenCalledTimes(1);
    expect(kinds(late.writes)).toEqual(['begin', 'record:no_charge_402']);
    const fusion = harness(), single = vi.fn(async () => limited());
    await expect(modelCall({ ...fusion.deps, retryTransient: false, adapter: adapterFor(single) }, call, plain))
      .rejects.toThrow('TURN_PROVIDER_BUSY');
    expect(kinds(fusion.writes)).toEqual(['begin', 'record:no_charge_402']);
  });

  it.each([
    ['no generation id', () => new Response(refusal, { status: 429 })],
    ['a body that is not the refusal envelope', () => limited(JSON.stringify({ error: { code: 429, message: 'slow down', extra: true } }))],
    ['a body that names a generation', () => limited(JSON.stringify({ id: 'gen-x', error: { code: 429, message: 'slow down' } }))],
    ['a body that is not JSON', () => limited('Too Many Requests')],
  ])('uncertain (%s): left unknown for the lookup and replaced before the retry, as before', async (_, response) => {
    const h = harness();
    const transport = vi.fn().mockResolvedValueOnce(response()).mockResolvedValueOnce(ok());
    await modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, plain);
    expect(kinds(h.writes)).toEqual(['begin', 'supersede', 'begin', 'record:ok']);
  });

  it('failed: a 429 whose body broke off is not a proof; it stays the user\'s unknown call when it cannot be sent again', async () => {
    const h = harness();
    const observation = { httpStatus: 429, stream: false, complete: false, transportIssue: 'body_error', rawBody: refusal.slice(0, 100),
      sourceHash: 'e'.repeat(64), observedByteLength: 100, generationId: 'gen-429-broken' };
    const send = vi.fn(async () => observation);
    const adapter = { prepareDispatch: vi.fn(async () => send) } as never;
    await expect(modelCall({ ...h.deps, retryTransient: false, adapter }, call, plain)).rejects.toThrow('TURN_CALL_UNKNOWN');
    expect(kinds(h.writes)).toEqual(['begin']);
  });
});
