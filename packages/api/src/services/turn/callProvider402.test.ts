/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it, vi } from 'vitest';
import { openRouterAdapter } from './provider/openRouterAdapter';
import { openRouterBound } from './provider/openRouterPolicy';
import { modelCall, type ModelCall } from './call';
import type { CounterStore } from './limiter';
import type { TurnDatabase } from './db';
import { logger } from '../../lib/logger';
vi.mock('../ownerAlerts/notify', () => ({ notifyOwner: vi.fn(async () => {}), OWNER_ALERT_TURN_BUDGET_MS: 2000 }));

/*
 * POSITIONING-FIX 2026-12-07 (staging turns 7008-7019, admin01): a provider 402 whose metadata the old whitelist did not know was
 * left "unknown", and the page offered a retry that could never succeed. A complete 402 is the no-charge refusal (Owner item 53).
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
const quiet = { sessionTombstoned: false, accountErasing: false, voiceSourceRevoked: false };
const slots: CounterStore = { take: async () => 1, drop: async () => undefined };
function harness() {
  const writes: Array<[string, Record<string, unknown>]> = [];
  let seq = 0;
  const db = {
    begin: vi.fn(async (a: Record<string, unknown>) => { writes.push(['begin', a]); return { state: 'running', status: 'dispatched', ...quiet }; }),
    identity: vi.fn(async (a: Record<string, unknown>) => { writes.push(['identity', a]); return { status: 'identified' }; }),
    record: vi.fn(async (a: Record<string, unknown>) => { writes.push(['record', a]); return { status: a.status, creditsLow: false, ...quiet }; }),
  } as unknown as TurnDatabase;
  return { writes, deps: { db, slots, actorId: 'a', turnId: 1, nextSeq: () => ++seq, sleep: async () => {} } };
}
const kinds = (writes: Array<[string, Record<string, unknown>]>) => writes.map(([k, a]) => k + (a.status ? ':' + a.status : ''));
const adapterFor = (transport: typeof fetch) => openRouterAdapter({ credential: async () => 'KEY', transport });
// The shape OpenRouter sends for a key over its credit limit: user_id beside the error, metadata without limit_source.
const keyLimit = JSON.stringify({ error: { code: 402, message: 'This request requires more credits, or fewer max_tokens. You requested up to 100 '
  + 'tokens, but can only afford 0. To increase, visit https://openrouter.ai/settings/keys and create a key with a higher total limit',
metadata: { provider_name: null, reason: 'key_limit_exceeded', synthetic_detail: { scope: 'key' } } }, user_id: 'synthetic-user' });

it.each([['streamed', streamed], ['plain', plain]])('a %s request answered 402 after a generation id was seen settles as no charge, never unknown', async (_, body) => {
  const h = harness(), warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const transport = vi.fn(async () => new Response(keyLimit, { status: 402, headers: { 'x-generation-id': 'gen-402' } }));
  const failure = await modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, body).catch(e => e);
  const unknown = warn.mock.calls.some(([, label]) => label === 'turn_call_unknown');
  warn.mockRestore();
  expect(failure.code).toBe('TURN_PROVIDER_402');
  expect(kinds(h.writes)).toEqual(['begin', 'record:no_charge_402']);
  expect(h.writes[1]![1]).toMatchObject({ actualUsd: null, nominalUsd: null, providerId: 'gen-402' });
  expect(unknown).toBe(false);
  expect(transport).toHaveBeenCalledTimes(1);
});

// PROVIDER-402 (controller-15): the 402's cause is kept, redacted, in the log and as the call's raw body.
it('a 402 keeps its cause, cut short and without anything key-like, in the log and the raw body', async () => {
  const h = harness(), warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const secret = 'sk-or-v1-' + 'f'.repeat(64);
  const body = JSON.stringify({ error: { code: 402, message: `Insufficient credits for key ${secret}. ` + 'x'.repeat(400),
    metadata: { provider_name: 'Anthropic', raw: { error: { type: 'billing', detail: 'Authorization: Bearer abc.def' } }, reason: 'key_limit_exceeded' } } });
  const transport = vi.fn(async () => new Response(body, { status: 402, headers: { 'x-generation-id': 'gen-402' } }));
  await expect(modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, plain)).rejects.toThrow('TURN_PROVIDER_402');
  const logged = warn.mock.calls.find(([, label]) => label === 'turn_call_provider_402')?.[2] as Record<string, unknown>;
  warn.mockRestore();
  const raw = String(h.writes[1]![1].raw);
  expect(JSON.parse(raw)).toEqual({ providerError: logged.providerError });
  expect(logged.providerError).toMatchObject({ httpStatus: 402, code: 402,
    metadata: { provider_name: 'Anthropic', reason: 'key_limit_exceeded' } });
  const summary = logged.providerError as { message: string; metadata: { raw: string } };
  expect(summary.message.startsWith('Insufficient credits for key [redacted].')).toBe(true);
  expect(Array.from(summary.message).length).toBeLessThanOrEqual(301);
  expect(summary.metadata.raw).toContain('billing');
  for (const leaked of [secret, 'abc.def', 'KEY']) expect(raw).not.toContain(leaked);
});

it('a non-2xx reply that ends unknown names the provider\'s error in the log', async () => {
  const h = harness(), warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const transport = vi.fn(async () => new Response('<html>upstream connect error token=abcdef</html>', { status: 503 }));
  await expect(modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, plain)).rejects.toThrow('TURN_CALL_UNKNOWN');
  const logged = warn.mock.calls.find(([, label]) => label === 'turn_call_unknown')?.[2] as Record<string, unknown>;
  warn.mockRestore();
  expect(logged.providerError).toEqual({ httpStatus: 503, bodyBytes: 48, bodyPreview: '<html>upstream connect error token=[redacted]</html>' });
});

it('a 402 body that carries any generation evidence is still not taken as a refusal', async () => {
  const h = harness();
  const transport = vi.fn(async () => new Response(JSON.stringify({ ...JSON.parse(keyLimit), usage: { cost: 0 } }), { status: 402 }));
  await expect(modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, plain)).rejects.toThrow('TURN_CALL_UNKNOWN');
});

// POSITIONING-FIX 2026-12-07 (staging turns 7022-7026): OpenRouter's credits below the request's maximum cost. Not retried, not charged,
// and logged as an error under the fixed keyword platform_credits_low, so an alert can search for it.
it('a 402 for OpenRouter credits is an error under platform_credits_low, sent once and never charged', async () => {
  const h = harness(), warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  const body = JSON.stringify({ error: { code: 402, message: "This request's maximum cost exceeds your available credits. Add credits, "
    + 'or lower max_tokens or prompt size.', metadata: { reason: 'weight_exceeds_budget', limit_source: 'openrouter_credits' } } });
  const transport = vi.fn(async () => new Response(body, { status: 402, headers: { 'x-generation-id': 'gen-402' } }));
  await expect(modelCall({ ...h.deps, adapter: adapterFor(transport), retryTransient: true }, call, plain)).rejects.toThrow('TURN_PROVIDER_402');
  const logged = error.mock.calls.find(([, label]) => label === 'turn_call_provider_402')?.[2] as Record<string, unknown>;
  const warned = warn.mock.calls.some(([, label]) => label === 'turn_call_provider_402');
  warn.mockRestore(); error.mockRestore();
  expect(logged).toMatchObject({ alert: 'platform_credits_low',
    providerError: { httpStatus: 402, metadata: { reason: 'weight_exceeds_budget', limit_source: 'openrouter_credits' } } });
  expect(warned).toBe(false);
  expect(transport).toHaveBeenCalledTimes(1);
  expect(kinds(h.writes)).toEqual(['begin', 'record:no_charge_402']);
  expect(h.writes[1]![1]).toMatchObject({ actualUsd: null, nominalUsd: null });
});

it('a 402 for a key limit stays a warning, without the platform_credits_low keyword', async () => {
  const h = harness(), warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  const transport = vi.fn(async () => new Response(keyLimit, { status: 402 }));
  await expect(modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, plain)).rejects.toThrow('TURN_PROVIDER_402');
  const errored = error.mock.calls.some(([, label]) => label === 'turn_call_provider_402');
  const logged = warn.mock.calls.find(([, label]) => label === 'turn_call_provider_402')?.[2] as Record<string, unknown>;
  warn.mockRestore(); error.mockRestore();
  expect(errored).toBe(false);
  expect(logged.alert).toBeUndefined();
});

// Owner 2026-12-07 turned on OpenRouter's BYOK-only routing: a model with no platform-owned provider key now fails before any
// generation with a plain 4xx (not a 402). It is never a transient failure: sent once, never superseded, never retried, and it ends
// TURN_CALL_UNKNOWN (the page says the reply broke off, nothing is charged, the hold comes back after the check). The exact status
// OpenRouter uses is not pinned here, so each plausible one is covered.
it.each([400, 403, 404])('a BYOK-only %s (no provider key for the model) is sent once and ends unknown, never retried', async status => {
  const h = harness(), warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const body = JSON.stringify({ error: { code: status, message: 'No allowed providers are available for the selected model.',
    metadata: { reason: 'byok_only_no_key' } } });
  const transport = vi.fn(async () => new Response(body, { status }));
  const supersede = vi.fn(async () => ({ superseded: true }));
  const failure = await modelCall({ ...h.deps, db: { ...h.deps.db, supersede } as unknown as TurnDatabase, adapter: adapterFor(transport),
    retryTransient: true }, call, streamed).catch(e => e);
  const logged = warn.mock.calls.find(([, label]) => label === 'turn_call_unknown')?.[2] as Record<string, unknown>;
  warn.mockRestore();
  expect(failure.code).toBe('TURN_CALL_UNKNOWN');
  expect(transport).toHaveBeenCalledTimes(1);
  expect(supersede).not.toHaveBeenCalled();
  expect(kinds(h.writes)).toEqual(['begin']);
  expect(logged).toMatchObject({ httpStatus: status, providerError: { httpStatus: status, metadata: { reason: 'byok_only_no_key' } } });
  expect(logged.retry).toBeUndefined();
});
