/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { moduleModelAdmission } from './moduleModelAdmission';
import { normalizeEndpointPricing } from '../../../shared/modelPricing';

// The settings come through admission's reader (one cached query); here the rows it returns.
const configured = vi.hoisted(() => ({ value: undefined as unknown, core: undefined as unknown }));
vi.mock('./admissionConfiguration', () => ({ readAdmissionConfiguration: async () =>
  ({ data: [{ key: 'runtime_payg', value: configured.value, raw: '' }, { key: 'core_path_v2', value: configured.core, raw: '' }], error: null }) }));

/*
 * POSITIONING-FIX 2026-12-07: staging's runtime_payg had Opus 5.5 profiled only for the jury (fusion_summary, fusion_compare), so a
 * module switched to it refused every positioning turn with TURN_MODEL_NOT_ADMITTED. Shapes as on staging, hashes synthetic.
 */
const hash = (c: string) => c.repeat(64);
const variant = (reasoning: unknown, extra: Record<string, unknown> = {}) => ({ evidenceReference: 'r', includesReasoning: true,
  manifestHash: hash('a'), outputLimit: 32768, outputStressSamples: 2, reasoning, testedOutputLimit: 2048, ...extra });
const base = { admissionPath: 'empirical', endpointTag: 'anthropic', evidenceVersion: 'e', marginTokens: 4096, maxBytes: 196608,
  maxMessages: 128, maxSchemaBytes: 16384, outputLimit: 32768, profileVersion: 'p', protocol: 'openrouter-chat-v1', templateTokens: 4096 };
const sonnet = { ...base, model: 'anthropic/claude-sonnet-5.5', maxTools: 9,
  evidence: { cacheCovered: true, completeCells: 15, costBoundPassed: true, distinctSamples: 60, includesReasoning: true, manifestHash: hash('b'),
    maxPromptToBytes: 0.56, maxPromptToUpper: 0.52, maxVerifiedMessages: 128, messageStressSamples: 12, outputLimit: 32768,
    outputSemantics: 'max-tokens-includes-reasoning', reference: 'r9', testedOutputLimit: 2048, variantsPerCell: 4 },
  purposes: ['skill', 'report', 'ordinary', 'skill_matching', 'fusion_review', 'fusion_compare'],
  reasoningVariants: [variant({ parameter: 'none' }), variant({ effort: 'low' }, { outputSemanticsEvidence: 'same-route-none', outputStressSamples: 0 })],
  requestFormats: ['agent-turn-v5-stream', 'serial-tools-v4-stream', 'serial-tools-v6-reasoning', 'fusion-json-v1-stream', 'fusion-text-v1-stream'] };
const opus = { ...base, model: 'anthropic/claude-opus-5.5', maxTools: 2,
  evidence: { cacheCovered: true, costBoundPassed: true, distinctSamples: 4, includesReasoning: true, manifestHash: hash('c'),
    maxPromptToBytes: 0.39, maxPromptToUpper: 0.38, maxVerifiedBytes: 185970, outputLimit: 32768, outputSemantics: 'max-tokens-includes-reasoning',
    reference: 'fusion', scope: 'fusion-request-shape', sizeBands: 2, testedOutputLimit: 2048,
    compareShape: { cacheCovered: true, costBoundPassed: true, distinctSamples: 4, manifestHash: hash('d'), maxPromptToBytes: 0.37,
      maxPromptToUpper: 0.35, maxVerifiedBytes: 185937, reference: 'compare', sizeBands: 2, testedOutputLimit: 2048 } },
  purposes: ['fusion_summary', 'fusion_compare'], reasoningVariants: [variant({ effort: 'low' })],
  requestFormats: ['fusion-json-v1-stream', 'fusion-text-v1-stream'] };
const effort = (level: string) => ({ effort: level, mode: 'effort', wire: 'reasoning_effort' });
const catalog = (model: string) => ({ fetchedAt: '2026-12-07T12:50:39.507Z', model,
  reasoning: { mandatory: false, defaultEnabled: null, supportedEfforts: ['low', 'medium', 'high'], defaultEffort: null, supportsMaxTokens: true },
  endpoints: [{ tag: 'anthropic', providerName: 'Anthropic', contextLength: 1000000, maxCompletionTokens: 128000,
    supportedParameters: ['reasoning', 'max_tokens', 'tools', 'tool_choice', 'reasoning_effort'] }] });
// OpenRouter's listings (USD per token): Sonnet $3/M in, $3.75/M cache write, $15/M out; Opus $4/M, $5/M, $20/M; 1M context each.
const pricing = (model: string, prompt: string, write: string, completion: string) => ({ model, fetchedAt: '2026-12-07T12:00:00.000Z',
  source: 'fixture', pricingHash: hash('f'), endpoints: [normalizeEndpointPricing('anthropic', 1000000,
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
};
const core = { enabled: true, stopLoss: { limitUsd: 1000, p: 8, poolSize: 8, uFastUsd: 3, uBigUsd: 5 }, decisionUpperUsd: '0.001' };
function admin(setting: unknown, coreValue: unknown = core) {
  configured.value = setting; configured.core = coreValue;
  return { from: () => {
    let id = '';
    const q = { select: () => q, eq: (_: string, value: string) => { id = value; return q; },
      maybeSingle: async () => ({ data: models[id] ?? null, error: null }) };
    return q;
  } } as unknown as SupabaseClient;
}
const settings = { version: 1, enabled: true, policyVersion: 'v', profiles: [sonnet, opus] };
// Opus 5.5 as admitted for positioning on 2026-12-07 (#2108): Sonnet's matrix borrowed, its own medium effort.
const opusMentor = { ...opus, purposes: [...sonnet.purposes], requestFormats: [...sonnet.requestFormats], maxTools: 9, evidence: sonnet.evidence,
  evidenceSource: { model: 'anthropic/claude-sonnet-5.5', endpointTag: 'anthropic', basis: 'same-family-tokenizer' },
  reasoningVariants: [variant({ effort: 'low' }), variant({ effort: 'medium' })] };
const admitted = { ...settings, profiles: [sonnet, opusMentor] };

describe('the model an administrator puts on a module', () => {
  it('is admitted when its profile covers positioning turns (skill, agent-turn format, its interactive reasoning)', async () => {
    await expect(moduleModelAdmission(admin(settings), 'S', now)).resolves.toEqual({ ok: true });
  });
  it('is refused when its only profile is the jury\'s (Opus 5.5 on staging, 2026-12-07)', async () => {
    await expect(moduleModelAdmission(admin(settings), 'O')).resolves.toEqual({ ok: false, reason: 'no_profile' });
  });
  it('is refused when its interactive reasoning has no evidenced variant, even with skill in the profile', async () => {
    const widened = { ...settings, profiles: [sonnet, { ...opus, ...{ purposes: ['skill'], requestFormats: ['agent-turn-v5-stream'],
      evidence: sonnet.evidence } }] };
    await expect(moduleModelAdmission(admin(widened), 'O')).resolves.toEqual({ ok: false, reason: 'no_profile' });
  });
  it('is refused when inactive, unknown, or when pay-as-you-go admission is off', async () => {
    await expect(moduleModelAdmission(admin(settings), 'OFF')).resolves.toMatchObject({ reason: 'model_inactive' });
    await expect(moduleModelAdmission(admin(settings), 'missing')).resolves.toMatchObject({ reason: 'model_inactive' });
    await expect(moduleModelAdmission(admin({ ...settings, enabled: false }), 'S')).resolves.toMatchObject({ reason: 'payg_disabled' });
  });
  // POSITIONING-FIX 2026-12-08: one call's bound must fit the stop-loss U_fast, or every turn is refused at open (TURN_STOP_LOSS_CONFIG).
  it('Opus 5.5 at $3 U_fast is admitted: its bound is the profile\'s prompt ceiling (about $1.68), not its 1M-token window ($5.66)', async () => {
    await expect(moduleModelAdmission(admin(admitted), 'O', now)).resolves.toEqual({ ok: true });
  });
  it('is refused, with its own reason, when one call could cost more than U_fast', async () => {
    await expect(moduleModelAdmission(admin(admitted, { ...core, stopLoss: { ...core.stopLoss, uFastUsd: 1.5 } }), 'O', now))
      .resolves.toEqual({ ok: false, reason: 'over_stop_loss' });
    // Sonnet at the same U_fast: (196,608 + 8,192) x $3.75/M + 32,768 x $15/M is about $1.26, within it.
    await expect(moduleModelAdmission(admin(admitted, { ...core, stopLoss: { ...core.stopLoss, uFastUsd: 1.5 } }), 'S', now))
      .resolves.toEqual({ ok: true });
  });
  it('is refused when the model has no usable price snapshot (every turn would be refused TURN_PRICE_UNAVAILABLE)', async () => {
    const unpriced = { ...models.O, id: 'U', config: { ...(models.O!.config as object), pricing: undefined } };
    models.U = unpriced;
    await expect(moduleModelAdmission(admin(admitted), 'U', now)).resolves.toEqual({ ok: false, reason: 'price_unavailable' });
    delete models.U;
  });
});
