import { describe, expect, it } from 'vitest';
import { deriveCreditsBalanceState, lowChatWarning } from './use-credits';

describe('deriveCreditsBalanceState', () => {
  it('keeps initial loading distinct from zero', () => {
    expect(deriveCreditsBalanceState({ isLoading: true })).toEqual({
      status: 'loading',
      credits: null,
      creditsExpiringSoon: null,
      creditsExpiryDate: null,
      warningLevel: null,
    });
  });

  it('treats a real zero as ready with an empty warning', () => {
    expect(deriveCreditsBalanceState({ data: { credits: 0 } })).toMatchObject({
      status: 'ready',
      credits: 0,
      warningLevel: 'empty',
    });
  });

  it('treats a positive balance as ready', () => {
    expect(deriveCreditsBalanceState({ data: { credits: 250 } })).toMatchObject({
      status: 'ready',
      credits: 250,
      warningLevel: 'none',
    });
  });

  it('makes a failed refetch unavailable even when stale positive data remains', () => {
    expect(deriveCreditsBalanceState({
      data: { credits: 500 },
      error: new Error('network unavailable'),
    })).toEqual({
      status: 'unavailable',
      credits: null,
      creditsExpiringSoon: null,
      creditsExpiryDate: null,
      warningLevel: null,
    });
  });

  it.each([null, undefined, '0', Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5])(
    'does not turn invalid balance %s into a ready zero',
    (credits) => {
      expect(deriveCreditsBalanceState({ data: { credits } })).toMatchObject({
        status: 'unavailable',
        credits: null,
        warningLevel: null,
      });
    },
  );
});

it('warns free v2 accounts with remaining chat credits once per account, never on the earmark alone', () => {
  const seen = new Set<string>();
  const claim = (key: string) => !seen.has(key) && !!seen.add(key);
  const state = (credits: number, freeV2: boolean) => deriveCreditsBalanceState({
    data: { credits, reservedReportCredits: 1000, freeV2, actorId: 'sample' },
  });
  expect(lowChatWarning(state(0, true), claim)).toBeNull();
  expect(lowChatWarning(state(201, true), claim)).toBeNull();
  expect(lowChatWarning(state(100, false), claim)).toBeNull();
  expect(lowChatWarning(state(200, true), claim)).toContain('报告专用的 1,000 积分还在');
  expect(lowChatWarning(state(100, true), claim)).toBeNull();
});
