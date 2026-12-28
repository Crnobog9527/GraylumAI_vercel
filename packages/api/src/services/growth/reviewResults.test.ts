/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { readReviewResults, reviewResult } from './reviewResults';

const base = { id: 'post', revision: 1, platform: 'instagram' as const, day7: 90, samples: 5, place: 2,
  manual: false, attempt: null };
const metrics = { views: 100, likes: 2, comments: 0, shares: 1 };
it('retains zero comments and includes saves only when available', () => {
  expect(reviewResult({ ...base, metrics })).toMatchObject({ interactions: 3, rate: .03, includesSaves: false, suggestion: 'ending' });
  expect(reviewResult({ ...base, metrics: { ...metrics, saves: 4 } })).toMatchObject({ interactions: 7, rate: .07, includesSaves: true });
});
it('keeps missing and zero distinct, including zero denominators', () => {
  expect(reviewResult({ ...base, metrics: { views: 12, likes: 0, shares: 0 } })).toMatchObject({ interactions: null, rate: null, shares: 0 });
  expect(reviewResult({ ...base, metrics: { ...metrics, views: 0 } })).toMatchObject({ interactions: 3, rate: null, reach: 0 });
  expect(reviewResult({ ...base, metrics: {} })).toMatchObject({ reach: null, rate: null, shares: null, interactions: null });
});
it('uses impressions only on X', () => {
  expect(reviewResult({ ...base, platform: 'x', metrics: { ...metrics, impressions: 10 } })).toMatchObject({ reach: 10, rate: .3 });
  expect(reviewResult({ ...base, platform: 'x', metrics })).toMatchObject({ reach: null, rate: null });
});

it('returns only checked publication results and refuses unexpected data', async () => {
  const id = '60000000-0000-4000-8000-000000000001';
  const input = { businessId: id, publicationIds: [id] };
  const result = { ...base, id, metrics, attempt: { variable: 'ending', metric: 'comments', adopted: 3 } };
  const db = (data: unknown) => ({ rpc: async () => ({ data, error: null }) }) as never;
  expect(await readReviewResults(db([result]), id, input)).toEqual([reviewResult({
    ...base, id, metrics, attempt: { variable: 'ending', metric: 'comments', adopted: 3 },
  })]);
  await expect(readReviewResults(db([{ ...result, outcome: 'better' }]), id, input)).rejects.toThrow('GROWTH_UNAVAILABLE');
  await expect(readReviewResults(db([{ ...result, metrics: { views: -1 } }]), id, input)).rejects.toThrow('GROWTH_UNAVAILABLE');
});
