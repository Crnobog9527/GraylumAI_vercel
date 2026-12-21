/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MODULE_MODEL_OVER_STOP_LOSS, moduleModelAdmission } from './moduleModelAdmission';
import { normalizeEndpointPricing } from '../../../shared/modelPricing';

// The settings come through admission's reader (one cached query); here the rows it returns.
const configured = vi.hoisted(() => ({ value: undefined as unknown, core: undefined as unknown, providers: undefined as unknown }));
vi.mock('./admissionConfiguration', () => ({ readAdmissionConfiguration: async () =>
  ({ data: [{ key: 'runtime_payg', value: configured.value, raw: '' }, { key: 'core_path_v2', value: configured.core, raw: '' },
    { key: 'runtime_payg_providers', value: configured.providers, raw: '' }], error: null }) }));

/*
 * BILL-ACTUAL PR-4 (Owner 2026-12-08): a module's model needs no billing profile. It is admitted when it is active, has a route this
 * workspace may use that is priced and takes tools, a valid interactive reasoning setting, and a smallest call under U_fast.
 * Shapes as on staging (2026-12-08), hashes synthetic.
 */
const hash = (c: string) => c.repeat(64);
const effort = (level: string) => ({ effort: level, mode: 'effort', wire: 'reasoning_effort' });
const catalog = (model: string, tag = 'anthropic', tools = true) => ({ fetchedAt: '2026-12-07T12:50:39.507Z', model,
  reasoning: { mandatory: false, defaultEnabled: null, supportedEfforts: ['low', 'medium', 'high'], defaultEffort: null, supportsMaxTokens: true },
  endpoints: [{ tag, providerName: tag, contextLength: 1000000, maxCompletionTokens: 128000,
    supportedParameters: ['reasoning', 'max_tokens', ...(tools ? ['tools', 'tool_choice'] : []), 'reasoning_effort'] }] });
// OpenRouter's listings (USD per token): Sonnet $3/M in, $3.75/M cache write, $15/M out; Opus $4/M, $5/M, $20/M; 1M context each.
const pricing = (model: string, prompt: string, write: string, completion: string, tag = 'anthropic') => ({ model,
  fetchedAt: '2026-12-07T12:00:00.000Z', source: 'fixture', pricingHash: hash('f'), endpoints: [normalizeEndpointPricing(tag, 1000000,
    { prompt, completion, input_cache_write: write })] });
const now = { now: () => Date.parse('2026-12-08T00:00:00Z') };
const models: Record<string, Record<string, unknown>> = {
  S: { id: 'S', model_id: 'anthropic/claude-sonnet-5.5', is_active: 'true', max_tokens: 128000, updated_at: '2026-12-07T00:00:00Z',
    config: { pricing: pricing('anthropic/claude-sonnet-5.5', '0.000003', '0.00000375', '0.000015'),
      reasoning: { catalog: catalog('anthropic/claude-sonnet-5.5'), route: 'anthropic', purposes: { interactive: effort('low'), review: effort('low') } } } },
  O: { id: 'O', model_id: 'anthropic/claude-opus-5.5', is_active: 'true', max_tokens: 128000, updated_at: '2026-12-07T00:00:00Z',
    config: { pricing: pricing('anthropic/claude-opus-5.5', '0.000004', '0.000005', '0.00002'),
      reasoning: { catalog: catalog('anthropic/claude-opus-5.5'), route: 'anthropic', purposes: { interactive: effort('medium'), review: effort('medium') } } } },
  OFF: { id: 'OFF', model_id: 'anthropic/claude-sonnet-5.5', is_active: 'false', max_tokens: 128000, config: {} },
  // Qwen on staging: priced only on alibaba, which the bring-your-own-key workspace refuses.
  Q: { id: 'Q', model_id: 'qwen/qwen3.8-max', is_active: 'true', max_tokens: 4096, updated_at: '2026-12-07T00:00:00Z',
    config: { pricing: pricing('qwen/qwen3.8-max', '0.0000012', '0.0000012', '0.000006', 'alibaba'),
      reasoning: { catalog: catalog('qwen/qwen3.8-max', 'alibaba'), route: null, purposes: { interactive: effort('low') } } } },
  // A route that takes no tool definitions: a mentor turn offers tools on every call.
  T: { id: 'T', model_id: 'anthropic/claude-sonnet-5.5', is_active: 'true', max_tokens: 128000, updated_at: '2026-12-07T00:00:00Z',
    config: { pricing: pricing('anthropic/claude-sonnet-5.5', '0.000003', '0.00000375', '0.000015'),
      reasoning: { catalog: catalog('anthropic/claude-sonnet-5.5', 'anthropic', false), route: 'anthropic',
        purposes: { interactive: effort('low') } } } },
};
const STAGING = { version: 1, allowedProviders: ['google-ai-studio', 'anthropic', 'openai'] };
const core = { enabled: true, stopLoss: { limitUsd: 1000, p: 8, poolSize: 8, uFastUsd: 3, uBigUsd: 5 }, decisionUpperUsd: '0.001' };
function admin(setting: unknown, coreValue: unknown = core, providers: unknown = STAGING) {
  configured.value = setting; configured.core = coreValue; configured.providers = providers;
  return { from: () => {
    let id = '';
    const q = { select: () => q, eq: (_: string, value: string) => { id = value; return q; },
      maybeSingle: async () => ({ data: models[id] ?? null, error: null }) };
    return q;
  } } as unknown as SupabaseClient;
}
// runtime_payg as on staging: an earlier release's profiles stay in the value and are never read.
const settings = { version: 1, enabled: true, policyVersion: 'v', profiles: [{ model: 'anthropic/claude-sonnet-5.5', purposes: ['fusion_review'] }] };

// A route whose output ceiling is its whole context (Codex P2 on #2122): admitted with the request frame left for the prompt; a
// context too short for any request is refused with its own reason (the quote refuses it the same way).
const narrow = (id: string, context: number) => {
  const base = models.S!, config = base.config as { pricing: { endpoints: unknown[] }; reasoning: { catalog: { endpoints: object[] } } };
  return { ...base, id, config: { ...config,
    pricing: { ...config.pricing, endpoints: [normalizeEndpointPricing('anthropic', context, { prompt: '0.000003', completion: '0.000015' })] },
    reasoning: { ...config.reasoning, catalog: { ...config.reasoning.catalog,
      endpoints: [{ ...config.reasoning.catalog.endpoints[0], contextLength: context, maxCompletionTokens: context }] } } } };
};
models.N16 = narrow('N16', 16384);
models.N8 = narrow('N8', 8192);

describe('the model an administrator puts on a module', () => {
  it('is admitted without a billing profile: Sonnet, and Opus 5.5 that had only the jury\'s profile (2026-12-07)', async () => {
    await expect(moduleModelAdmission(admin(settings), 'S', now)).resolves.toEqual({ ok: true });
    await expect(moduleModelAdmission(admin({ ...settings, profiles: undefined }), 'O', now)).resolves.toEqual({ ok: true });
  });
  it('is refused when inactive, unknown, or when pay-as-you-go admission is off', async () => {
    await expect(moduleModelAdmission(admin(settings), 'OFF')).resolves.toMatchObject({ reason: 'model_inactive' });
    await expect(moduleModelAdmission(admin(settings), 'missing')).resolves.toMatchObject({ reason: 'model_inactive' });
    await expect(moduleModelAdmission(admin({ ...settings, enabled: false }), 'S')).resolves.toMatchObject({ reason: 'payg_disabled' });
  });
  it('is refused with the plain reason when its only route is one the workspace cannot use (Qwen on alibaba)', async () => {
    await expect(moduleModelAdmission(admin(settings), 'Q', now)).resolves.toEqual({ ok: false, reason: 'no_route',
      text: '这个模型在 OpenRouter 上只有 阿里云 线路，当前账号只能走 Google AI Studio、Anthropic、OpenAI 的线路。' });
  });
  it('refuses every model while the environment names no usable providers', async () => {
    await expect(moduleModelAdmission(admin(settings, core, null), 'S', now)).resolves.toMatchObject({ reason: 'providers_unset' });
  });
  it('is refused when its route takes no tools (a mentor call always carries them)', async () => {
    await expect(moduleModelAdmission(admin(settings), 'T', now)).resolves.toMatchObject({ reason: 'no_tools' });
  });
  // The smallest call (a one-word request, a sentence or two of answer after the effort's thinking) must fit U_fast, or
  // turn_call_begin refuses every call (TURN_CALL_TOO_LARGE). Opus medium: 8,192 x $5/M + 2,048 x $20/M is about $0.082;
  // Sonnet low: 8,192 x $3.75/M + 2,048 x $15/M is about $0.061.
  it('is refused, with its own reason, when even the smallest call could cost more than U_fast', async () => {
    const tight = { ...core, stopLoss: { ...core.stopLoss, uFastUsd: 0.07 } };
    await expect(moduleModelAdmission(admin(settings, tight), 'O', now))
      .resolves.toEqual({ ok: false, reason: 'over_stop_loss', text: MODULE_MODEL_OVER_STOP_LOSS });
    await expect(moduleModelAdmission(admin(settings, tight), 'S', now)).resolves.toEqual({ ok: true });
  });
  it('admits a route whose output ceiling is its whole context, and refuses one too short to hold a request', async () => {
    await expect(moduleModelAdmission(admin(settings), 'N16', now)).resolves.toEqual({ ok: true });
    await expect(moduleModelAdmission(admin(settings), 'N8', now)).resolves.toMatchObject({ ok: false, reason: 'no_room' });
  });
  it('is refused when the model has no usable price snapshot (every turn would be refused TURN_PRICE_UNAVAILABLE)', async () => {
    const unpriced = { ...models.O, id: 'U', config: { ...(models.O!.config as object), pricing: undefined } };
    models.U = unpriced;
    await expect(moduleModelAdmission(admin(settings), 'U', now)).resolves.toMatchObject({ ok: false, reason: 'price_unavailable' });
    delete models.U;
  });
});
