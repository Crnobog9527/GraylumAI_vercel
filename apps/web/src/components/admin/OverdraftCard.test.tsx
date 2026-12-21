/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/trpc/client', () => ({ trpc: {} }));
import { overdraftSummary, parseOverdraftDraft } from './OverdraftCard';

describe('«每轮最多透支积分»', () => {
  it('saves whole numbers from 0 to 100 and never reads an empty box as 0', () => {
    expect(['0', ' 10 ', '100'].map(parseOverdraftDraft)).toEqual([0, 10, 100].map(value => ({ ok: true, value })));
    for (const bad of ['', ' ', '101', '-1', '2.5', 'abc', '1e2', '0010']) {
      expect(parseOverdraftDraft(bad), bad).toMatchObject({ ok: false, message: '请填 0 到 100 之间的整数' });
    }
  });

  it('says what is in effect: the saved value, no overdraft at 0, or the default when nothing usable is saved', () => {
    const view = { overdraftCredits: 10, source: 'configured' as const, defaultCredits: 10 };
    expect(overdraftSummary(view)).toBe('当前每轮最多透支 10 积分。');
    expect(overdraftSummary({ ...view, overdraftCredits: 0 })).toContain('不透支');
    expect(overdraftSummary({ ...view, source: 'default' })).toContain('还没保存过，按默认值 10');
    expect(overdraftSummary({ ...view, source: 'invalid' })).toContain('请重新保存');
  });
});
