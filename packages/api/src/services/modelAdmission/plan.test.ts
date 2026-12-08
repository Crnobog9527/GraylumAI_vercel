/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import prices from '../../../../../scripts/payg-profile/plan-prices-vertex-2026-10-05.json';
import { requestFor } from '../../../../../scripts/payg-profile/sampling';
import { createAdmissionPlan, requestBody, type Route } from './plan';
import { decimal } from '../turn/provider/decimal';
import { openRouterCallBound } from '../turn/provider/openRouterPolicy';

const source = prices.routes.find(r => r.model === 'openai/gpt-6-luna')!;
const route: Route = { model: source.model, providerName: source.providerName, limits: { providerSlug: source.endpointTag,
  contextTokens: source.contextTokens, promptUsdPerMillion: source.prompt, completionUsdPerMillion: source.completion,
  requestUsd: source.request, ...(source.write ? { cacheWriteUsdPerMillion: source.write } : {}) } };

it('builds the output-limit and tool-call probes with the same bytes as the #665 sampler', () => {
  const plan = createAdmissionPlan(route, [{ parameter: 'none' }], { parameter: 'none' });
  for (const sample of plan.samples.filter(s => s.kind === 'output' || s.kind === 'tools')) {
    const theirs = requestFor(source as never, sample.category as never, sample.target, sample.variant, sample.O, sample.reasoning,
      sample.messageCount, sample.neutralJson, sample.kind === 'output').body;
    expect(requestBody(route, sample)).toBe(theirs);
  }
});

it('plans the light probe: mixed text, the same call again, one output-limit call per reasoning setting and a tool call', () => {
  const plan = createAdmissionPlan(route, [{ parameter: 'none' }, { effort: 'low' }], { parameter: 'none' });
  expect(plan.samples.map(s => s.kind)).toEqual(['ratio', 'cache', 'output', 'output', 'tools']);
  const [ratio, cache, , , tools] = plan.samples;
  // The cache probe repeats the ratio probe byte for byte.
  expect(cache!.requestHash).toBe(ratio!.requestHash);
  expect(new Set(plan.samples.map(s => s.id)).size).toBe(plan.samples.length);
  // The mixed text has Chinese, English, code and JSON in it, and is long enough for any provider's prompt cache.
  const body = requestBody(route, ratio!);
  for (const marker of ['中文材料', 'antidisestablishmentarianism', 'const id_7f90a', '\\"nested\\"']) expect(body).toContain(marker);
  expect(ratio!.B).toBe(32768);
  expect(tools!.tools).toBe(1);
  expect(tools!.messages).toBe(32);
  for (const sample of plan.samples) {
    expect(sample.T).toBe(sample.B + 8192);
    expect(sample.upperUsd).toBe(openRouterCallBound(route.limits, sample.O, sample.T).upperUsd);
  }
  expect(decimal(plan.upperUsd)).toBe(plan.samples.reduce((n, s) => n + decimal(s.upperUsd), 0n));
  // Deterministic: the runner rebuilds the plan on every step and compares this hash.
  expect(createAdmissionPlan(route, [{ parameter: 'none' }, { effort: 'low' }], { parameter: 'none' }).manifestHash)
    .toBe(plan.manifestHash);
  expect(createAdmissionPlan({ ...route, limits: { ...route.limits, promptUsdPerMillion: '9' } },
    [{ parameter: 'none' }, { effort: 'low' }], { parameter: 'none' }).manifestHash).not.toBe(plan.manifestHash);
  // Four calls for a model with one reasoning setting (Owner 2026-12-08: 4–5 calls).
  expect(createAdmissionPlan(route, [{ parameter: 'none' }], { parameter: 'none' }).samples).toHaveLength(4);
});
