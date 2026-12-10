import { describe, expect, it } from 'vitest';
import { calculateTokenCacheHitRate } from './performanceCostReport';

describe('calculateTokenCacheHitRate', () => {
  it('reports the cached share of input tokens', () => {
    expect(calculateTokenCacheHitRate([
      { input_tokens: 300, cached_tokens: 100 },
      { input_tokens: 500, cached_tokens: 100 },
    ])).toBe(20);
    expect(calculateTokenCacheHitRate([{ input_tokens: 200, cached_tokens: 0 }])).toBe(0);
    expect(calculateTokenCacheHitRate([])).toBe(0);
  });

  it('returns unknown instead of 0% when any row did not record cache usage', () => {
    expect(calculateTokenCacheHitRate([
      { input_tokens: 300, cached_tokens: 100 },
      { input_tokens: 200, cached_tokens: null },
    ])).toBeNull();
  });

  it('returns unknown when any row did not record input usage', () => {
    // Would otherwise read as 100%.
    expect(calculateTokenCacheHitRate([{ input_tokens: null, cached_tokens: 100 }])).toBeNull();
    // Another row's cache hits would otherwise be measured against an incomplete denominator.
    expect(calculateTokenCacheHitRate([
      { input_tokens: 100, cached_tokens: 100 },
      { input_tokens: null, cached_tokens: 0 },
    ])).toBeNull();
  });
});
