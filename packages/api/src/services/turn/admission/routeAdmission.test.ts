/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { allowedProviders, chooseRoute, modelImageInput, REQUEST_FRAME_TOKENS, routeOutputCeiling, routeOutputLimit, routeRefusalText, routeTakesTools, runtimePaygSettings,
  smallestCallUsd } from './routeAdmission';
import { openRouterBound } from '../provider/openRouterPolicy';

const STAGING = ['google-ai-studio', 'anthropic', 'openai'];
const endpoint = (tag: string, tools = true) => ({ tag, providerName: tag, supportedParameters: tools ? ['tools', 'reasoning'] : ['reasoning'],
  contextLength: 1_000_000, maxCompletionTokens: 64_000 });
const config = (tags: string[], route: string | null = null, extra: Record<string, unknown> = {}) => ({ ...extra, reasoning: {
  route, purposes: {}, catalog: { fetchedAt: '2026-12-08T00:00:00Z', model: 'test/model', reasoning: null, endpoints: tags.map(tag => endpoint(tag)) } } });
const refused = (choice: ReturnType<typeof chooseRoute>) => { if (choice.ok) throw new Error('admitted'); return choice; };

describe('BILL-ACTUAL PR-4 route admission', () => {
  it('locks a model to the route its reasoning setting names, when that route is priced and allowed', () => {
    const tags = ['amazon-bedrock', 'anthropic', 'anthropic/fast'];
    expect(chooseRoute(config(tags, 'anthropic'), tags, STAGING)).toEqual({ ok: true, tag: 'anthropic' });
    const bedrock = refused(chooseRoute(config(tags, 'amazon-bedrock'), tags, STAGING));
    expect(bedrock.reason).toBe('route_not_allowed');
    expect(routeRefusalText(bedrock)).toContain('Amazon Bedrock');
  });

  it('takes the one allowed priced route of a model without a named route (GPT-6 Luna on staging)', () => {
    const tags = ['openai/flex', 'google-vertex/global', 'amazon-bedrock/global', 'openai', 'azure', 'openai/fast'];
    expect(chooseRoute(config(tags), tags, STAGING)).toEqual({ ok: true, tag: 'openai' });
    // Several allowed routes and none named: never guessed.
    const two = refused(chooseRoute(config(['openai', 'anthropic']), ['openai', 'anthropic'], STAGING));
    expect(two.reason).toBe('no_route');
    expect(routeRefusalText(two)).toContain('选定一条');
  });

  it('refuses a model whose only routes the workspace cannot use, with the reason in plain Chinese (Qwen on alibaba)', () => {
    const tags = ['alibaba/us-east-1', 'alibaba'];
    const qwen = refused(chooseRoute(config(tags), tags, STAGING));
    expect(qwen.reason).toBe('no_route');
    expect(routeRefusalText(qwen)).toBe('这个模型在 OpenRouter 上只有 阿里云 线路，当前账号只能走 Google AI Studio、Anthropic、OpenAI 的线路。');
  });

  it('refuses every model while the environment has no allowed providers, and a route outside the catalog or snapshot', () => {
    const unset = refused(chooseRoute(config(['anthropic'], 'anthropic'), ['anthropic'], undefined));
    expect(unset.reason).toBe('providers_unset');
    expect(routeRefusalText(unset)).toContain('还没有设置');
    expect(allowedProviders({ data: [], error: null })).toBeUndefined();
    expect(allowedProviders({ data: [{ key: 'runtime_payg_providers', value: { version: 1, allowedProviders: STAGING } }], error: null }))
      .toEqual(STAGING);
    expect(allowedProviders({ data: [{ key: 'runtime_payg_providers', value: { version: 1, allowedProviders: [] } }], error: null }))
      .toBeUndefined();
    // Priced but missing from the catalog, or in the catalog without a price: not a route.
    expect(refused(chooseRoute(config([]), ['anthropic'], STAGING)).reason).toBe('no_route');
    expect(refused(chooseRoute(config(['anthropic'], 'anthropic'), [], STAGING)).reason).toBe('route_not_allowed');
  });

  it('reads the image allowance, output ceiling and tool support from the model row', () => {
    const row = config(['anthropic'], 'anthropic', { imageInput: { maxDataUrlBytes: 819_223, maxEdge: 2048 } });
    expect(modelImageInput(row)).toEqual({ maxDataUrlBytes: 819_223, maxEdge: 2048 });
    expect(modelImageInput(config(['anthropic']))).toBeUndefined();
    expect(routeOutputLimit(row, 'anthropic')).toBe(64_000);
    // The ceiling a call may ask for also leaves the request frame inside the route's context.
    expect(routeOutputCeiling(row, 'anthropic', 1_000_000)).toBe(64_000);
    expect(routeOutputCeiling(row, 'anthropic', 64_000)).toBe(64_000 - REQUEST_FRAME_TOKENS);
    expect(routeOutputCeiling(row, 'anthropic', REQUEST_FRAME_TOKENS)).toBeLessThan(1);
    expect(routeTakesTools(row, 'anthropic')).toBe(true);
    expect(routeTakesTools(row, 'openai')).toBe(false);
  });

  it('keeps an earlier release\'s billing profiles in runtime_payg readable but unused', () => {
    expect(runtimePaygSettings.safeParse({ version: 1, enabled: true, policyVersion: 'v', profiles: [{ any: 'thing' }] }).success).toBe(true);
    expect(runtimePaygSettings.safeParse({ version: 1, enabled: true, policyVersion: 'v' }).success).toBe(true);
    expect(runtimePaygSettings.safeParse({ version: 1, enabled: true, policyVersion: 'v', allowedProviders: STAGING }).success).toBe(false);
  });

  // Opus 5.5: a 1M-token window at $5 in / $25 out per million (cache write $6.25). Priced on its whole window one call cost about
  // $5.7, above U_fast $3, and every turn was refused (POSITIONING-FIX). The smallest call it can make is a few cents.
  const opus = { providerSlug: 'anthropic', contextTokens: 1_000_000, promptUsdPerMillion: '5', completionUsdPerMillion: '25',
    cacheWriteUsdPerMillion: '6.25', requestUsd: '0' };
  it('prices the smallest call, not the context window: Opus fits under U_fast', () => {
    const smallest = smallestCallUsd(opus, { effort: 'low' }, 32_768);
    expect(smallest).toBeLessThan(0.2);
    expect(Number(openRouterBound(opus, 32_768).upperUsd)).toBeGreaterThan(3);
  });

  it('a model whose least output alone costs more than U_fast is above it', () => {
    const dear = { ...opus, completionUsdPerMillion: '2000' };
    expect(smallestCallUsd(dear, { effort: 'high' }, 32_768)).toBeGreaterThan(3);
  });
});
