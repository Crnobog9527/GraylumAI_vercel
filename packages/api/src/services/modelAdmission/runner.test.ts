/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createHash } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdmissionPlan, type Route } from './plan';
import type { AdmissionRoute } from './route';
import { createRuntimeBudget } from '../turn/settings/budget';
import { matchedProfile, paygProductionSettings } from '../turn/admission/paygHostPolicy';
import { ADMISSION_CONFIG_KEY, ADMISSION_RUNS_KEY, runsState } from './state';
import { decimal } from '../turn/provider/decimal';

const routeState = vi.hoisted(() => ({ current: undefined as unknown, refusal: undefined as string | undefined }));
vi.mock('./route', () => ({ loadAdmissionRoute: vi.fn(async () => routeState.refusal
  ? { ok: false, reason: routeState.refusal } : { ok: true, route: routeState.current }) }));
vi.mock('../models/openRouterKey', async original => ({ ...(await original()), readOpenRouterKeyOrUnset: vi.fn(async () => 'SYNTHETIC_KEY') }));
const { cancelAdmission, estimateAdmission, startAdmission, tickAdmission } = await import('./runner');

const MODEL_ID = '20000000-0000-4000-8000-000000000001', OTHER_ID = '20000000-0000-4000-8000-000000000002';
const MODEL = 'qwen/qwen-3.8-max', TAG = 'alibaba', PROVIDER = 'Alibaba';
const base: Route = { model: MODEL, providerName: PROVIDER, limits: { providerSlug: TAG, contextTokens: 262144,
  promptUsdPerMillion: '1.2', completionUsdPerMillion: '6', requestUsd: '0' } };
const pricingHash = 'c'.repeat(64);
function admissionRoute(limits = base.limits): AdmissionRoute {
  const route = { ...base, limits };
  return { ...route, endpointTag: TAG, pricingHash, outputLimit: 32768, reasoning: [{ effort: 'low' }],
    matrixReasoning: { parameter: 'none' }, plan: createAdmissionPlan(route, [{ effort: 'low' }], { parameter: 'none' }),
    nominal: { version: 'nominal-v1', pricingHash, endpointTag: TAG, timeOfDay: [],
      tiers: [{ minPromptTokens: 0, prompt: limits.promptUsdPerMillion, completion: limits.completionUsdPerMillion, request: '0' }] },
  } as AdmissionRoute;
}

/** system_settings only, with the compare-and-swap the code relies on. */
const stopLoss = (uFastUsd: number) => ({ enabled: true, stopLoss: { limitUsd: 100, p: 8, poolSize: 8, uFastUsd, uBigUsd: 10 } });
function fakeDb(rows: Record<string, unknown>) {
  // Staging's stop-loss single-call limit is 3 dollars; a row given by the test wins.
  const store = new Map(Object.entries({ core_path_v2: stopLoss(3), ...rows }).map(([k, v]) => [k, structuredClone(v)]));
  const from = (table: string) => {
    if (table !== 'system_settings') throw new Error('unexpected table ' + table);
    return {
      select: () => ({ eq: (_: string, key: string) => ({ maybeSingle: async () =>
        ({ data: store.has(key) ? { value: structuredClone(store.get(key)) } : null, error: null }) }) }),
      insert: (row: { key: string; value: unknown }) => ({ select: async () => {
        if (store.has(row.key)) return { data: null, error: { code: '23505' } };
        store.set(row.key, structuredClone(row.value));
        return { data: [{ key: row.key }], error: null };
      } }),
      update: (patch: { value: unknown }) => ({ eq: (_: string, key: string) => ({ eq: (__: string, expected: string) => ({
        select: async () => {
          if (!store.has(key) || JSON.stringify(store.get(key)) !== expected) return { data: [], error: null };
          store.set(key, structuredClone(patch.value));
          return { data: [{ key }], error: null };
        } }) }) }),
    };
  };
  return { db: { from } as unknown as SupabaseClient, store };
}

const existing = { model: 'anthropic/claude-sonnet-5.5', endpointTag: 'anthropic' };
function payg() {
  const reference = 'pr665-r9-results-a1d98dde80b4';
  return { version: 1, enabled: true, policyVersion: 'test-policy', profiles: [{ ...existing, protocol: 'openrouter-chat-v1',
    profileVersion: reference, evidenceVersion: reference, admissionPath: 'empirical', templateTokens: 4096, marginTokens: 4096,
    maxBytes: 196608, maxMessages: 128, maxTools: 9, maxSchemaBytes: 16384, purposes: ['skill'], requestFormats: ['agent-turn-v5-stream'],
    reasoningVariants: [{ reasoning: { effort: 'low' }, outputLimit: 32768, testedOutputLimit: 2048, evidenceReference: reference,
      manifestHash: 'a'.repeat(64), outputStressSamples: 2, includesReasoning: true }], outputLimit: 32768,
    evidence: { reference, manifestHash: 'a'.repeat(64), distinctSamples: 60, messageStressSamples: 12, maxVerifiedMessages: 128,
      completeCells: 15, variantsPerCell: 4, maxPromptToBytes: 0.4, maxPromptToUpper: 0.38, outputLimit: 32768, testedOutputLimit: 2048,
      outputSemantics: 'max-tokens-includes-reasoning', includesReasoning: true, cacheCovered: true, costBoundPassed: true } }] };
}

type Reply = { prompt?: (bytes: number) => number; provider?: string; finish?: string; completion?: number; throws?: boolean;
  cached?: number; noEndpoints?: boolean };
let calls = 0;
const seenBodies = new Set<string>();
function transport(reply: (n: number, body: Record<string, unknown>, bytes: number) => Reply = () => ({})) {
  return vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const text = String(init?.body), body = JSON.parse(text), n = calls++;
    const r = reply(n, body, Buffer.byteLength(text));
    if (r.throws) throw new Error('connection lost');
    if (r.noEndpoints) return new Response(JSON.stringify({ error: { code: 404, message: 'No endpoints found',
      metadata: { failed_routing_step: 'Add BYOK Endpoints' } } }), { status: 404, headers: { 'content-type': 'application/json' } });
    const stress = String(JSON.stringify(body.messages)).includes('000001 through 010000');
    const completion = r.completion ?? (stress ? body.max_tokens : 12);
    const prompt = (r.prompt ?? (b => Math.floor(b * 0.3)))(Buffer.byteLength(text));
    // A repeated request is served from the prompt cache unless the reply says otherwise.
    const cached = r.cached ?? (seenBodies.has(text) ? Math.floor(prompt * 0.8) : 0);
    seenBodies.add(text);
    return new Response(JSON.stringify({ id: `gen-${n}`, model: MODEL, provider: r.provider ?? PROVIDER, object: 'chat.completion',
      choices: [{ index: 0, finish_reason: r.finish ?? (stress ? 'length' : 'stop'), message: { role: 'assistant', content: 'ok' } }],
      usage: { prompt_tokens: prompt, completion_tokens: completion, cost: 0.0001, prompt_tokens_details: { cached_tokens: cached } } }),
    { headers: { 'content-type': 'application/json' } });
  });
}
const longBudget = () => createRuntimeBudget(() => 0);
const config = (maxRunUsd = '50') => ({ enabled: true, maxRunUsd });

beforeEach(() => { routeState.current = admissionRoute(); routeState.refusal = undefined; calls = 0; seenBodies.clear(); });

it('estimates the highest possible cost and refuses to start when off, over the cap or not confirmed exactly', async () => {
  const plan = (routeState.current as AdmissionRoute).plan;
  const off = fakeDb({ runtime_payg: payg() });
  expect(await estimateAdmission(off.db, MODEL_ID)).toMatchObject({ ok: true, upperUsd: plan.upperUsd, reason: 'disabled' });
  expect(await startAdmission(off.db, { modelId: MODEL_ID, confirmUsd: plan.upperUsd, actorId: 'admin' }))
    .toEqual({ ok: false, reason: 'disabled' });
  const small = fakeDb({ runtime_payg: payg(), [ADMISSION_CONFIG_KEY]: config('0.01') });
  expect(await startAdmission(small.db, { modelId: MODEL_ID, confirmUsd: plan.upperUsd, actorId: 'admin' }))
    .toEqual({ ok: false, reason: 'over_cap' });
  const on = fakeDb({ runtime_payg: payg(), [ADMISSION_CONFIG_KEY]: config() });
  expect(await startAdmission(on.db, { modelId: MODEL_ID, confirmUsd: '0.01', actorId: 'admin' }))
    .toEqual({ ok: false, reason: 'estimate_changed' });
  expect(on.store.has(ADMISSION_RUNS_KEY)).toBe(false);
  routeState.refusal = 'reasoning_not_configured';
  expect(await estimateAdmission(on.db, MODEL_ID)).toEqual({ ok: false, reason: 'reasoning_not_configured' });
});

it('a model whose one call could freeze more than the stop-loss single-call limit is refused before any spend', async () => {
  const plan = (routeState.current as AdmissionRoute).plan;
  // 196608 bytes + 8192 prompt tokens at 1.2 $/M and 32768 output tokens at 6 $/M: about 0.45 dollars per call.
  const low = fakeDb({ runtime_payg: payg(), [ADMISSION_CONFIG_KEY]: config(), core_path_v2: stopLoss(0.2) });
  expect(await estimateAdmission(low.db, MODEL_ID)).toMatchObject({ ok: false, reason: 'freeze_over_limit', uFastUsd: '0.200000000000' });
  expect(await startAdmission(low.db, { modelId: MODEL_ID, confirmUsd: plan.upperUsd, actorId: 'admin' }))
    .toEqual({ ok: false, reason: 'freeze_over_limit' });
  const none = fakeDb({ runtime_payg: payg(), [ADMISSION_CONFIG_KEY]: config(), core_path_v2: { enabled: true } });
  expect(await estimateAdmission(none.db, MODEL_ID)).toMatchObject({ ok: false, reason: 'stop_loss_unavailable' });
  // Lowered while the run went: every probe passes, nothing is written.
  const { db, store } = fakeDb({ runtime_payg: payg(), [ADMISSION_CONFIG_KEY]: config() });
  await startAdmission(db, { modelId: MODEL_ID, confirmUsd: plan.upperUsd, actorId: 'admin' });
  store.set('core_path_v2', stopLoss(0.2));
  expect(await tickAdmission(db, { transport: transport(), budget: longBudget() })).toBe('failed');
  expect(runsState.parse(store.get(ADMISSION_RUNS_KEY)).last[MODEL_ID]).toMatchObject({ reason: 'freeze_over_limit', passed: 4 });
  expect(store.get('runtime_payg')).toEqual(payg());
});

it('a model whose evidence another profile borrows is not re-measured', async () => {
  const settings = payg();
  (settings.profiles[0] as Record<string, unknown>).model = MODEL;
  settings.profiles.push({ ...structuredClone(settings.profiles[0]!), model: 'x/borrower',
    evidenceSource: { model: MODEL, endpointTag: TAG, basis: 'same-family-tokenizer' } } as never);
  const { db } = fakeDb({ runtime_payg: settings, [ADMISSION_CONFIG_KEY]: config() });
  expect(await estimateAdmission(db, MODEL_ID)).toEqual({ ok: false, reason: 'borrowed_source' });
});

it('runs the light probe, writes one evidenced profile next to the others, and the model is then admitted', async () => {
  const { db, store } = fakeDb({ runtime_payg: payg(), [ADMISSION_CONFIG_KEY]: config() });
  const plan = (routeState.current as AdmissionRoute).plan;
  const started = await startAdmission(db, { modelId: MODEL_ID, confirmUsd: plan.upperUsd, actorId: 'admin' });
  expect(started.ok).toBe(true);
  // Starting again is the same run; another model waits.
  expect(await startAdmission(db, { modelId: MODEL_ID, confirmUsd: plan.upperUsd, actorId: 'admin' })).toEqual(started);
  expect(await startAdmission(db, { modelId: OTHER_ID, confirmUsd: plan.upperUsd, actorId: 'admin' }))
    .toEqual({ ok: false, reason: 'busy' });
  const send = transport();
  expect(await tickAdmission(db, { transport: send, budget: longBudget() })).toBe('passed');
  expect(send).toHaveBeenCalledTimes(plan.samples.length);
  const bodies = send.mock.calls.map(call => createHash('sha256').update(String(call[1]?.body)).digest('hex'));
  expect(new Set(bodies)).toEqual(new Set(plan.samples.map(s => s.requestHash)));
  const state = runsState.parse(store.get(ADMISSION_RUNS_KEY));
  expect(state.active).toBeNull();
  expect(state.last[MODEL_ID]).toMatchObject({ status: 'passed', passed: plan.samples.length, unknownCostSamples: 0,
    purposes: ['ordinary', 'skill', 'skill_matching', 'report', 'fusion_review', 'fusion_summary', 'fusion_compare'] });
  expect(decimal(state.last[MODEL_ID]!.spentUsd)).toBe(decimal('0.0001') * BigInt(plan.samples.length));
  const settings = paygProductionSettings.parse(store.get('runtime_payg'));
  expect(settings.profiles.map(p => p.model)).toEqual([existing.model, MODEL]);
  const profile = settings.profiles[1]!;
  // Four calls: mixed text, the same again (cache), one output-limit call for the one reasoning setting, a tool call.
  expect(plan.samples).toHaveLength(4);
  expect(profile).toMatchObject({ endpointTag: TAG, outputLimit: 32768, evidence: { scope: 'light-probe', probes: 4,
    ratioMargin: 1.3, toolFormatChecked: true, cacheCovered: true, manifestHash: plan.manifestHash } });
  expect(profile.reasoningVariants).toMatchObject([{ reasoning: { effort: 'low' }, outputStressSamples: 1 }]);
  expect(profile.evidence.reference.startsWith('model-admit-')).toBe(true);
  // The measured ratio (about 0.3 here) with the 1.3 margin.
  expect(profile.evidence.maxPromptToBytes).toBeGreaterThan(0.3);
  expect(profile.evidence.maxPromptToBytes).toBeLessThanOrEqual(0.3 * 1.3 + 1e-6);
  const admitted = matchedProfile(settings.profiles, { modelId: MODEL_ID, model: MODEL, protocol: 'openrouter-chat-v1',
    providerLimits: { ...base.limits, contextTokens: 262144 } } as never,
  [{ modelId: MODEL_ID, phase: 'skill', outputLimit: 32768, requestFormat: 'agent-turn-v5-stream', reasoning: { effort: 'low' } }]);
  expect(admitted).toBe(profile);
  // Measuring again replaces this model's profile; it never adds a second one.
  const again = await startAdmission(db, { modelId: MODEL_ID, confirmUsd: plan.upperUsd, actorId: 'admin' });
  expect(again.ok).toBe(true);
  expect(await tickAdmission(db, { transport: transport(), budget: longBudget() })).toBe('passed');
  expect(paygProductionSettings.parse(store.get('runtime_payg')).profiles.map(p => p.model)).toEqual([existing.model, MODEL]);
});

it.each([
  ['prompt_ratio', 0, { prompt: (b: number) => Math.ceil(b * 0.55) }],
  ['cache_not_observed', 1, { cached: 0 }],
  ['wrong_route', 1, { provider: 'Novita' }],
  ['output_limit_not_reached', 2, { finish: 'stop' }],
  ['ambiguous_send', 3, { throws: true }],
  ['route_unavailable', 0, { noEndpoints: true }],
] as const)('a probe that fails (%s) stops the run at once and writes no profile', async (reason, at, reply) => {
  const { db, store } = fakeDb({ runtime_payg: payg(), [ADMISSION_CONFIG_KEY]: config() });
  const plan = (routeState.current as AdmissionRoute).plan;
  await startAdmission(db, { modelId: MODEL_ID, confirmUsd: plan.upperUsd, actorId: 'admin' });
  const send = transport(n => n === at ? reply : {});
  expect(await tickAdmission(db, { transport: send, budget: longBudget() })).toBe('failed');
  expect(send.mock.calls.filter(call => String(call[0]).endsWith('chat/completions'))).toHaveLength(at + 1);
  const state = runsState.parse(store.get(ADMISSION_RUNS_KEY));
  expect(state.last[MODEL_ID]).toMatchObject({ status: 'failed', reason, passed: at });
  expect(state.last[MODEL_ID]!.unknownCostSamples).toBe(reason === 'ambiguous_send' || reason === 'route_unavailable' ? 1 : 0);
  // A refused route has no generation to look up.
  if (reason === 'route_unavailable') expect(send.mock.calls.some(call => String(call[0]).includes('/generation'))).toBe(false);
  expect(store.get('runtime_payg')).toEqual(payg());
});

it('continues across invocations when time runs short, and never resends a sample whose outcome is unknown', async () => {
  const { db, store } = fakeDb({ runtime_payg: payg(), [ADMISSION_CONFIG_KEY]: config() });
  const plan = (routeState.current as AdmissionRoute).plan;
  await startAdmission(db, { modelId: MODEL_ID, confirmUsd: plan.upperUsd, actorId: 'admin' });
  let clock = 0;
  const budget = createRuntimeBudget(() => clock);
  const send = transport(() => { clock += 100_000; return {}; });
  expect(await tickAdmission(db, { transport: send, budget })).toBe('continued');
  const sent = send.mock.calls.length;
  expect(sent).toBeGreaterThan(0);
  expect(sent).toBeLessThan(plan.samples.length);
  expect(runsState.parse(store.get(ADMISSION_RUNS_KEY)).active!.lease).toBeNull();
  // A crash after marking the next sample as sent: the following step stops instead of sending it again.
  const state = runsState.parse(store.get(ADMISSION_RUNS_KEY));
  const next = plan.samples.find(s => !state.active!.results[s.id])!;
  state.active!.results[next.id] = { state: 'sent', at: new Date(0).toISOString() };
  state.active!.lease = { id: '30000000-0000-4000-8000-000000000001', until: new Date(Date.now() + 60_000).toISOString() };
  store.set(ADMISSION_RUNS_KEY, state);
  const later = transport();
  expect(await tickAdmission(db, { transport: later, budget: longBudget() })).toBe('busy');
  state.active!.lease = { id: '30000000-0000-4000-8000-000000000001', until: new Date(Date.now() - 1).toISOString() };
  store.set(ADMISSION_RUNS_KEY, state);
  expect(await tickAdmission(db, { transport: later, budget: longBudget() })).toBe('failed');
  expect(later).not.toHaveBeenCalled();
  const done = runsState.parse(store.get(ADMISSION_RUNS_KEY));
  expect(done.last[MODEL_ID]).toMatchObject({ status: 'failed', reason: 'interrupted', unknownCostSamples: 1 });
});

it('stops before a sample would take the spend past the cap', async () => {
  const plan = (routeState.current as AdmissionRoute).plan;
  const cap = plan.samples.slice(0, 3).reduce((n, s) => n + decimal(s.upperUsd), 0n);
  const capUsd = `${cap / 1000000000000n}.${String(cap % 1000000000000n).padStart(12, '0')}`;
  const { db, store } = fakeDb({ runtime_payg: payg(), [ADMISSION_CONFIG_KEY]: config() });
  await startAdmission(db, { modelId: MODEL_ID, confirmUsd: plan.upperUsd, actorId: 'admin' });
  const state = runsState.parse(store.get(ADMISSION_RUNS_KEY));
  state.active!.capUsd = capUsd;
  store.set(ADMISSION_RUNS_KEY, state);
  // Each sample costs its whole upper bound here.
  const send = transport();
  const priced = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const response = await send(url, init), body = await response.json();
    const sample = plan.samples.find(s => s.requestHash === createHash('sha256').update(String(init?.body)).digest('hex'))!;
    body.usage.cost = Number(sample.upperUsd);
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  });
  expect(await tickAdmission(db, { transport: priced, budget: longBudget() })).toBe('failed');
  expect(priced).toHaveBeenCalledTimes(3);
  expect(runsState.parse(store.get(ADMISSION_RUNS_KEY)).last[MODEL_ID]).toMatchObject({ reason: 'budget_reached' });
});

it('a cancelled run stops before its next sample; a changed price or route voids the run', async () => {
  const plan = (routeState.current as AdmissionRoute).plan;
  const { db, store } = fakeDb({ runtime_payg: payg(), [ADMISSION_CONFIG_KEY]: config() });
  const started = await startAdmission(db, { modelId: MODEL_ID, confirmUsd: plan.upperUsd, actorId: 'admin' });
  expect(await cancelAdmission(db, started.ok ? started.runId : '')).toBe(true);
  const send = transport();
  expect(await tickAdmission(db, { transport: send, budget: longBudget() })).toBe('cancelled');
  expect(send).not.toHaveBeenCalled();
  await startAdmission(db, { modelId: MODEL_ID, confirmUsd: plan.upperUsd, actorId: 'admin' });
  routeState.current = admissionRoute({ ...base.limits, promptUsdPerMillion: '2.4' });
  expect(await tickAdmission(db, { transport: send, budget: longBudget() })).toBe('failed');
  expect(runsState.parse(store.get(ADMISSION_RUNS_KEY)).last[MODEL_ID]).toMatchObject({ reason: 'route_changed' });
  expect(send).not.toHaveBeenCalled();
  expect(await tickAdmission(db, { transport: send })).toBe('idle');
});
