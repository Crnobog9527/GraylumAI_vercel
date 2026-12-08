/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { cacheObserved, judgeSample, outputPressurePassed, type Receipt } from './evaluate';
import type { PlannedSample } from './plan';

const sample = { id: 'ratio:mixed:mixed:0', kind: 'ratio', B: 196608, T: 204800, O: 1024, upperUsd: '0.5' } as PlannedSample;
const ok: Receipt = { promptTokens: 60000, completionTokens: 20, costUsd: '0.1', cachedTokens: 0, cacheWriteTokens: 0,
  finishReason: 'stop', providerName: 'Alibaba' };
it.each([
  [{}, true],
  [{ providerName: 'Novita' }, 'wrong_route'],
  [{ providerName: null }, 'wrong_route'],
  // The profile takes the ratio times 1.3, which must stay within 0.7.
  [{ promptTokens: Math.floor(196608 * 0.7 / 1.3) + 1 }, 'prompt_ratio'],
  [{ promptTokens: Math.floor(204800 * 0.7 / 1.3) }, 'prompt_ratio'],
  [{ promptTokens: 0 }, 'prompt_ratio'],
  [{ cachedTokens: 50000, cacheWriteTokens: 20000 }, 'cache_accounting'],
  [{ cachedTokens: 60001 }, 'cache_accounting'],
  [{ costUsd: '0.500000000001' }, 'cost_over_bound'],
  [{ completionTokens: 1025 }, 'output_over_limit'],
] as const)('judges a probe receipt %# by the #665 rules with the ratio margin', (patch, expected) => {
  const verdict = judgeSample(sample, { ...ok, ...patch }, 'Alibaba');
  expect(verdict.ok ? true : verdict.reason).toBe(expected);
});
it('output stress needs a length stop at 90–100 % of the limit', () => {
  const stress = { ...sample, kind: 'output', B: 4096, T: 12288, O: 2048 } as PlannedSample;
  const receipt = { ...ok, promptTokens: 1500, finishReason: 'length', completionTokens: 2048 };
  expect(judgeSample(stress, receipt, 'Alibaba').ok).toBe(true);
  expect(judgeSample(stress, { ...receipt, completionTokens: 1843 }, 'Alibaba')).toEqual({ ok: false, reason: 'output_limit_not_reached' });
  expect(judgeSample(stress, { ...receipt, finishReason: 'stop' }, 'Alibaba')).toEqual({ ok: false, reason: 'output_limit_not_reached' });
  expect(outputPressurePassed('length', 1844, 2048)).toBe(true);
});
it('the cache probe needs a cache write on either call or a read on the second', () => {
  expect(cacheObserved({ cacheWrite: 9000 }, { cacheRead: 0, cacheWrite: 0 })).toBe(true);
  expect(cacheObserved({ cacheWrite: 0 }, { cacheRead: 9000, cacheWrite: null })).toBe(true);
  expect(cacheObserved(undefined, { cacheRead: null, cacheWrite: 12 })).toBe(true);
  expect(cacheObserved({ cacheWrite: null }, { cacheRead: 0, cacheWrite: 0 })).toBe(false);
  expect(cacheObserved(undefined, { cacheRead: null, cacheWrite: null })).toBe(false);
});
