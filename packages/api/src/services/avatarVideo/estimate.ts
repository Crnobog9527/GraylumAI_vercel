/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { Render } from './heygen';

// Offline preview only. These amounts describe the proposed hold and outcome, never a ledger write.
export function estimate({ script, quality }: Pick<Render, 'script' | 'quality'>) {
  const seconds = Math.ceil(Array.from(script.trim()).length / 4);
  if (!seconds) throw new Error('AVATAR_SCRIPT_CHANGED');
  const rate = quality === 'turbo' ? 15 : 30;
  return { seconds, rate, estimatedCredits: seconds * rate };
}

type Outcome = { status: 'completed'; seconds: number } | { status: 'failed' | 'pending' | 'processing' | 'unknown' };

export function previewOutcome(quote: ReturnType<typeof estimate>, result: Outcome, elapsedMs: number) {
  if (result.status === 'failed') return { action: 'refund', credits: 0, release: quote.estimatedCredits } as const;
  if (result.status === 'completed' && Number.isSafeInteger(result.seconds) && result.seconds > 0) {
    const credits = result.seconds * quote.rate;
    if (Number.isSafeInteger(credits)) {
      return { action: 'settle', credits, release: Math.max(0, quote.estimatedCredits - credits) } as const;
    }
  }
  // A missing or invalid result is not proof of failure. Never refund or dispatch again on timeout.
  return { action: elapsedMs >= 24 * 60 * 60 * 1000 ? 'manual' : 'wait', held: quote.estimatedCredits } as const;
}
