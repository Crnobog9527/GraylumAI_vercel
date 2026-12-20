/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { estimate, previewOutcome } from './estimate';

it('uses Unicode characters and the original rate for the estimated and actual duration', () => {
  const quote = estimate({ script: '  口播示例🎬 ', quality: 'standard' });
  expect(quote).toEqual({ seconds: 2, rate: 30, estimatedCredits: 60 });
  expect(previewOutcome(quote, { status: 'completed', seconds: 1 }, 0)).toEqual({ action: 'settle', credits: 30, release: 30 });
  expect(previewOutcome(quote, { status: 'completed', seconds: 3 }, 0)).toEqual({ action: 'settle', credits: 90, release: 0 });
  expect(previewOutcome(quote, { status: 'failed' }, 0)).toEqual({ action: 'refund', credits: 0, release: 60 });
  expect(() => estimate({ script: ' ', quality: 'turbo' })).toThrow('AVATAR_SCRIPT_CHANGED');
});

it('keeps the estimate until a definitive result, escalating after 24 hours', () => {
  const quote = estimate({ script: '测试', quality: 'turbo' });
  const day = 86_400_000;
  for (const result of [{status:'unknown'}, {status:'pending'}, {status:'processing'}, {status:'completed',seconds:0},
    {status:'completed',seconds:Number.MAX_SAFE_INTEGER}] as const) {
    expect(previewOutcome(quote, result, day - 1)).toEqual({ action: 'wait', held: 15 });
    expect(previewOutcome(quote, result, day)).toEqual({ action: 'manual', held: 15 });
  }
});
