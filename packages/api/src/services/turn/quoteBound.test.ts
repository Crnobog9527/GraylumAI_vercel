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
vi.mock('../billingUnit', async original => ({ ...await original<object>(), readMultiplierSnapshot: async (_admin: unknown, ids: string[]) =>
  ({ creditsPerUsd: '100', defaultMultiplier: '1', models: Object.fromEntries(ids.map(id => [id, { multiplier: '1' }])) }) }));
vi.mock('../models/openRouterKey', async original => ({ ...await original<object>(), readOpenRouterKeyOrUnset: async () => 'sk-or-test' }));

import { chatQuote, profilePromptLimits } from './quote';
import { fusionCall, fusionQuote } from './fusionQuote';
import { turnPolicy } from './policy';
import { openRouterBound, PROMPT_FRAME_TOKENS, requestPromptTokensUpper } from './provider/openRouterPolicy';
import { AGENT_TURN_REQUEST_FORMAT } from './provider/providerRequest';
import { CHAT_MAX_IMAGES, imageTokensUpper } from './provider/imageInput';
import { REQUEST_FRAME_TOKENS } from './admission/routeAdmission';
import { admitModel } from './admission/moduleModelAdmission';

/*
 * POSITIONING-FIX 2026-12-08: Opus 5.5 was admitted for positioning (borrowed Sonnet evidence, #2108), but one call's bound priced
 * its whole 1M-token context window: about $5.7, above the stop-loss U_fast of $3, so turn_open refused every mentor turn
 * (TURN_STOP_LOSS_CONFIG). The bound is now the most prompt one request may carry (REQUEST_RULES.maxBytes). Prices and shapes as on
 * staging, hashes synthetic.
 */
const OPUS = 'anthropic/claude-opus-5.5';
const hash = (c: string) => c.repeat(64);
// BILL-ACTUAL PR-4: no billing profile; runtime_payg is the switch and the workspace's providers are their own setting.
const settings = () => ({ version: 1, enabled: true, policyVersion: 'v' });
const STAGING = { version: 1, allowedProviders: ['google-ai-studio', 'anthropic', 'openai'] };
const configuration = (value: unknown, providers: unknown = STAGING) => ({ data: [{ key: 'runtime_payg', value, raw: '' },
  { key: 'runtime_payg_providers', value: providers, raw: '' }], error: null }) as never;
// OpenRouter's Opus 5.5 listing: 1M context, $4/M input, $5/M cache write, $20/M output (USD per token in the catalog).
const opusRow = (extra: Record<string, unknown> = {}) => ({ id: 'O', model_id: OPUS, is_active: 'true', max_tokens: 128000,
  updated_at: '2026-12-07T00:00:00Z', config: { ...extra,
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

describe('one model call\'s bound is the most prompt one request may carry', () => {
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
    // The allowance is the model row's (config.imageInput, moved there from the retired billing profiles).
    rows.model = opusRow({ imageInput: { maxDataUrlBytes: 819223, maxEdge: 2048 } });
    const quote = await chatQuote({} as SupabaseClient, { configuration: configuration(settings()), modelId: 'O', inputBytes: 196608, image: true });
    expect(quote.providerLimits.promptTokensUpper).toBe(196608 + CHAT_MAX_IMAGES * imageTokensUpper(2048, 2048) + PROMPT_FRAME_TOKENS);
  });

  // Codex P2 on #2122: a route whose output ceiling equals its context (16,384 and 16,384) quoted its whole window as output and
  // could never open (BILL2_PROVIDER_CAPACITY). The output ceiling leaves the request frame for the prompt, here and in admission.
  const narrowRow = (context: number) => {
    const row = opusRow();
    row.config.pricing.endpoints = [normalizeEndpointPricing('anthropic', context, { prompt: '0.000004', completion: '0.00002',
      input_cache_write: '0.000005' })];
    row.config.reasoning.catalog.endpoints = [{ ...row.config.reasoning.catalog.endpoints[0]!, contextLength: context,
      maxCompletionTokens: context }];
    return row;
  };
  it('a route whose output ceiling is its whole context still opens, with the request frame left for the prompt', async () => {
    rows.model = narrowRow(16384);
    const quote = await chatQuote({} as SupabaseClient, { configuration: configuration(settings()), modelId: 'O', inputBytes: 1, use: mentorUse });
    expect(quote.outputLimit).toBe(16384 - REQUEST_FRAME_TOKENS);
    // Admission (the model page, enabling, a module's model) reaches the same verdict on the same row: usable, and it opens.
    await expect(admitModel({} as SupabaseClient, configuration(settings()), rows.model as never)).resolves.toEqual({ ok: true });
    // With a prompt bound (the review's own request), a longer prompt leaves less output, as each call does; none left is too large.
    const bounded = await chatQuote({} as SupabaseClient, { configuration: configuration(settings()), modelId: 'O', inputBytes: 1,
      use: mentorUse, bound: { promptBytes: 100 } });
    expect(Number(bounded.upperUsd)).toBeGreaterThan(0);
    await expect(chatQuote({} as SupabaseClient, { configuration: configuration(settings()), modelId: 'O', inputBytes: 1, use: mentorUse,
      bound: { promptBytes: 8192 } })).rejects.toMatchObject({ code: 'TURN_INPUT_TOO_LARGE' });
    // A context that cannot hold the frame at all is not admitted.
    rows.model = narrowRow(8192);
    await expect(chatQuote({} as SupabaseClient, { configuration: configuration(settings()), modelId: 'O', inputBytes: 1, use: mentorUse }))
      .rejects.toMatchObject({ code: 'TURN_MODEL_NOT_ADMITTED' });
    await expect(admitModel({} as SupabaseClient, configuration(settings()), rows.model as never)).resolves.toEqual({ ok: false,
      reason: 'no_room', text: '这个模型这条线路的上下文太短，放不下一次请求再加上回答，选了以后对话会失败。' });
  });

  // Codex P2 on #2122 (second round): a compare column keeps its whole output, so on such a route a request that leaves too little
  // room is that column's "cannot take the request" (TURN_INPUT_TOO_LARGE, priceCompareColumns' tooLarge), not a provider error.
  it('a compare call on a narrow route is refused as too large an input when its whole output does not fit', async () => {
    rows.model = narrowRow(16384);
    const fusion = (outputTokens: number) => fusionQuote({} as SupabaseClient, { configuration: configuration(settings()), modelId: 'O',
      phase: 'fusion_compare', outputTokens, key: 'sk-or-test' });
    const body = JSON.stringify({ messages: [{ role: 'user', content: 'x'.repeat(2000) }], max_tokens: 8192 });
    const full = await fusion(8192);
    expect(full.outputLimit).toBe(16384 - REQUEST_FRAME_TOKENS);
    expect(() => fusionCall(full, body)).toThrow(expect.objectContaining({ code: 'TURN_INPUT_TOO_LARGE' }));
    // With room for the body, the same route prices the call.
    expect(Number(fusionCall(await fusion(4096), body.replace('8192', '4096')).upperUsd)).toBeGreaterThan(0);
  });

  it('a chat with an image is refused on a model the administrator gave no image allowance', async () => {
    rows.model = opusRow();
    await expect(chatQuote({} as SupabaseClient, { configuration: configuration(settings()), modelId: 'O', inputBytes: 1, image: true }))
      .rejects.toMatchObject({ code: 'TURN_IMAGE_UNSUPPORTED' });
  });

  // BILL-ACTUAL PR-4: the third place a route is checked: every quote, so a setting changed after enabling still refuses the model.
  it('refuses a model whose route the workspace may not use, and every model while no providers are set', async () => {
    rows.model = opusRow();
    await expect(chatQuote({} as SupabaseClient, { configuration: configuration(settings(), { version: 1, allowedProviders: ['openai'] }),
      modelId: 'O', inputBytes: 1 })).rejects.toMatchObject({ code: 'TURN_MODEL_NOT_ADMITTED' });
    await expect(chatQuote({} as SupabaseClient, { configuration: configuration(settings(), null), modelId: 'O', inputBytes: 1 }))
      .rejects.toMatchObject({ code: 'TURN_MODEL_NOT_ADMITTED' });
    await expect(chatQuote({} as SupabaseClient, { configuration: configuration({ ...settings(), enabled: false }), modelId: 'O', inputBytes: 1 }))
      .rejects.toMatchObject({ code: 'TURN_PAYG_DISABLED' });
    // Admitted as configured, its locked route is the one quoted.
    const quote = await chatQuote({} as SupabaseClient, { configuration: configuration(settings()), modelId: 'O', inputBytes: 1 });
    expect(quote.providerLimits.providerSlug).toBe('anthropic');
    expect(quote.profile.endpointTag).toBe('anthropic');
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
