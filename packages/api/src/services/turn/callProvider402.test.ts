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

it('a 402 body that carries any generation evidence is still not taken as a refusal', async () => {
  const h = harness();
  const transport = vi.fn(async () => new Response(JSON.stringify({ ...JSON.parse(keyLimit), usage: { cost: 0 } }), { status: 402 }));
  await expect(modelCall({ ...h.deps, adapter: adapterFor(transport) }, call, plain)).rejects.toThrow('TURN_CALL_UNKNOWN');
});
