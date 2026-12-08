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

it('builds the same request bytes as the #665 sampler for every sample kind', () => {
  const plan = createAdmissionPlan(route, [{ parameter: 'none' }], { parameter: 'none' });
  const checked = new Set<string>();
  for (const sample of plan.samples) {
    const key = `${sample.kind}:${sample.band}`;
    if (checked.has(key)) continue;
    checked.add(key);
    const ours = requestBody(route, sample);
    const theirs = requestFor(source as never, sample.category, sample.target, sample.variant, sample.O, sample.reasoning,
      sample.messageCount, sample.neutralJson, sample.kind === 'output').body;
    expect(ours).toBe(theirs);
  }
  expect(checked.size).toBe(1 + 3 + 6);
});

it('plans 60 matrix, 12 message-stress and two output-stress samples per reasoning setting, each within the profile limits', () => {
  const plan = createAdmissionPlan(route, [{ parameter: 'none' }, { effort: 'low' }], { parameter: 'none' });
  expect(plan.samples.filter(s => s.kind === 'matrix')).toHaveLength(60);
  expect(plan.samples.filter(s => s.kind === 'messages')).toHaveLength(12);
  expect(plan.samples.filter(s => s.kind === 'output')).toHaveLength(4);
  expect(new Set(plan.samples.map(s => s.id)).size).toBe(plan.samples.length);
  expect(new Set(plan.samples.map(s => s.requestHash)).size).toBe(plan.samples.length);
  expect(Math.max(...plan.samples.map(s => s.B))).toBeLessThanOrEqual(196608);
  expect(Math.max(...plan.samples.map(s => s.messages))).toBe(128);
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
});
