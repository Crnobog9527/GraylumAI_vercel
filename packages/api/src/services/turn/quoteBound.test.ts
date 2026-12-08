/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizeEndpointPricing } from '../../shared/modelPricing';
import { readPricingSnapshot } from '../../shared/modelPricing';

const rows = vi.hoisted(() => ({ model: undefined as Record<string, unknown> | undefined }));
vi.mock('./admission/admissionConfiguration', async original => ({ ...await original<object>(),
  readAdmissionModel: async () => ({ data: rows.model, error: null }) }));
vi.mock('./admission/pricingAdmission', async original => ({ ...await original<object>(),
  readPricingStates: async (_admin: unknown, quotes: Array<{ modelId: string }>) =>
    new Map([[quotes[0]!.modelId, { row: rows.model, snapshot: readPricingSnapshot(rows.model!.config) }]]) }));
vi.mock('../billingUnit', () => ({ readMultiplierSnapshot: async (_admin: unknown, ids: string[]) =>
  ({ creditsPerUsd: '100', defaultMultiplier: '1', models: Object.fromEntries(ids.map(id => [id, { multiplier: '1' }])) }) }));
vi.mock('../models/openRouterKey', async original => ({ ...await original<object>(), readOpenRouterKeyOrUnset: async () => 'sk-or-test' }));

import { chatQuote, profilePromptLimits } from './quote';
import { turnPolicy } from './policy';
import { openRouterBound, PROMPT_FRAME_TOKENS, requestPromptTokensUpper } from './provider/openRouterPolicy';
import { AGENT_TURN_REQUEST_FORMAT } from './provider/providerRequest';
import { CHAT_MAX_IMAGES, imageTokensUpper } from './provider/imageInput';

/*
 * POSITIONING-FIX 2026-12-08: Opus 5.5 was admitted for positioning (borrowed Sonnet evidence, #2108), but one call's bound priced
 * its whole 1M-token context window: about $5.7, above the stop-loss U_fast of $3, so turn_open refused every mentor turn
 * (TURN_STOP_LOSS_CONFIG). The bound is now the most prompt the profile lets through. Prices and shapes as on staging, hashes synthetic.
 */
const SONNET = 'anthropic/claude-sonnet-5.5', OPUS = 'anthropic/claude-opus-5.5';
const hash = (c: string) => c.repeat(64);
const variant = (reasoning: unknown) => ({ evidenceReference: 'r', includesReasoning: true, manifestHash: hash('a'), outputLimit: 32768,
  outputStressSamples: 2, reasoning, testedOutputLimit: 2048 });
const evidence = { cacheCovered: true, completeCells: 15, costBoundPassed: true, distinctSamples: 60, includesReasoning: true,
  manifestHash: hash('b'), maxPromptToBytes: 0.56, maxPromptToUpper: 0.52, maxVerifiedMessages: 128, messageStressSamples: 12,
  outputLimit: 32768, outputSemantics: 'max-tokens-includes-reasoning', reference: 'r9', testedOutputLimit: 2048, variantsPerCell: 4 };
const profile = (model: string, extra: Record<string, unknown> = {}) => ({ admissionPath: 'empirical', endpointTag: 'anthropic',
  evidenceVersion: 'e', marginTokens: 4096, maxBytes: 196608, maxMessages: 128, maxSchemaBytes: 16384, outputLimit: 32768,
  profileVersion: 'p', protocol: 'openrouter-chat-v1', templateTokens: 4096, model, maxTools: 9, evidence,
  purposes: ['skill', 'report', 'ordinary', 'skill_matching'], reasoningVariants: [variant({ effort: 'low' }), variant({ effort: 'medium' })],
  requestFormats: ['agent-turn-v5-stream', 'serial-tools-v4-stream', 'serial-tools-v6-reasoning'], ...extra });
const settings = (opus: Record<string, unknown> = {}) => ({ version: 1, enabled: true, policyVersion: 'v', profiles: [profile(SONNET),
  profile(OPUS, { evidenceSource: { model: SONNET, endpointTag: 'anthropic', basis: 'same-family-tokenizer' }, ...opus })] });
const configuration = (value: unknown) => ({ data: [{ key: 'runtime_payg', value, raw: '' }], error: null }) as never;
// OpenRouter's Opus 5.5 listing: 1M context, $4/M input, $5/M cache write, $20/M output (USD per token in the catalog).
const opusRow = () => ({ id: 'O', model_id: OPUS, is_active: 'true', max_tokens: 128000, updated_at: '2026-12-07T00:00:00Z', config: {
  pricing: { model: OPUS, fetchedAt: '2026-12-07T12:00:00.000Z', source: 'fixture', pricingHash: hash('f'),
    endpoints: [normalizeEndpointPricing('anthropic', 1000000, { prompt: '0.000004', completion: '0.00002',
      input_cache_read: '0.0000004', input_cache_write: '0.000005' })] },
  reasoning: { route: 'anthropic', purposes: { interactive: { effort: 'medium', mode: 'effort', wire: 'reasoning_effort' } },
    catalog: { model: OPUS, fetchedAt: '2026-12-07T12:00:00.000Z',
      reasoning: { mandatory: false, defaultEnabled: null, supportedEfforts: ['low', 'medium', 'high'], defaultEffort: null, supportsMaxTokens: true },
      endpoints: [{ tag: 'anthropic', providerName: 'Anthropic', contextLength: 1000000, maxCompletionTokens: 128000,
        supportedParameters: ['reasoning', 'max_tokens', 'tools', 'tool_choice', 'reasoning_effort'] }] } } } });
const mentorUse = { phase: 'skill', requestFormat: AGENT_TURN_REQUEST_FORMAT, purpose: 'interactive' } as const;
const stopLoss = { limitUsd: 1000, p: 8, poolSize: 8, uFastUsd: 3, uBigUsd: 5 };

describe('one model call\'s bound is the most prompt its billing profile lets through', () => {
  it('an Opus-priced 1M-context model opens a mentor turn under U_fast = $3 (was refused at open, 2026-12-08)', async () => {
    rows.model = opusRow();
    const quote = await chatQuote({} as SupabaseClient, { configuration: configuration(settings()), modelId: 'O', inputBytes: 196608, use: mentorUse });
    // (196,608 bytes + 8,192 frame tokens) x $5/M cache write + 32,768 output tokens x $20/M.
    expect(quote.providerLimits.promptTokensUpper).toBe(196608 + PROMPT_FRAME_TOKENS);
    expect(Number(quote.upperUsd)).toBeCloseTo(204800 * 5 / 1e6 + 32768 * 20 / 1e6, 9);
    // The whole context window would have been $5.66, above U_fast: the refusal the Owner saw.
    const windowLimits = { ...quote.providerLimits, promptTokensUpper: undefined };
    expect(Number(openRouterBound(windowLimits, quote.outputLimit).upperUsd)).toBeGreaterThan(stopLoss.uFastUsd);
    // The mentor turn's hold (one call, topped up later) passes turn_open's check: holdUsd <= stopLoss.uFastUsd.
    const policy = turnPolicy({ topUp: true, q: quote.q, multiplier: quote.multiplier, modelUpperUsd: quote.upperUsd, stopLoss,
      limits: { model: 2, paidTools: 0, freeTools: 1, decisions: 0 }, historyItems: 100, inputBytes: quote.inputLimit, startThresholdCredits: 1 });
    expect(policy.holdUsd).toBeLessThanOrEqual(stopLoss.uFastUsd);
    // The adapter re-derives the same bound from the identity it is sent (openRouterAdapter prepareDispatch).
    expect(openRouterBound(quote.identity.providerLimits!, quote.identity.outputLimit!).upperUsd).toBe(quote.upperUsd);
  });

  it('a chat that may carry images counts every one the allowance admits at its largest', async () => {
    rows.model = opusRow();
    const allowance = { maxDataUrlBytes: 819223, maxEdge: 2048 };
    const quote = await chatQuote({} as SupabaseClient, { configuration: configuration(settings({ imageInput: allowance })),
      modelId: 'O', inputBytes: 196608, image: true });
    expect(quote.providerLimits.promptTokensUpper).toBe(196608 + CHAT_MAX_IMAGES * imageTokensUpper(2048, 2048) + PROMPT_FRAME_TOKENS);
  });

  it('never above the context window, and a request within the cap is always within the ceiling', () => {
    const small = { providerSlug: 'anthropic', contextTokens: 100000, promptUsdPerMillion: '1', completionUsdPerMillion: '1', requestUsd: '0' };
    expect(profilePromptLimits(small, 196608).promptTokensUpper).toBe(100000);
    const limits = profilePromptLimits({ ...small, contextTokens: 1000000 }, 196608, 2 * 10000);
    // The largest text body the callers let through (assertRuntimeRequestCapacity) plus two images within their allowance.
    const images = [{ dataUrlBytes: 800000, tokensUpper: 10000 }, { dataUrlBytes: 700000, tokensUpper: 10000 }];
    expect(requestPromptTokensUpper(196608 + 1500000, images)).toBe(limits.promptTokensUpper);
    expect(requestPromptTokensUpper(196609 + 1500000, images)).toBeGreaterThan(limits.promptTokensUpper!);
  });
});
