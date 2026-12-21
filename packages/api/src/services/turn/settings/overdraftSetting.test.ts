/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../../../lib/logger';
import { actualPolicy } from '../policy';
import { OVERDRAFT_KEY, parseOverdraft, readOverdraftCredits } from './overdraftSetting';
import type { ConfigurationRows } from './settingsRows';

// BILL-ACTUAL (Owner 2026-12-09): the overdraft is an admin setting, read with a turn's admission settings and frozen in its policy.
const rows = (value?: unknown): ConfigurationRows => ({
  data: [{ key: 'primary_model_id', value: 'm' }, ...(value === undefined ? [] : [{ key: OVERDRAFT_KEY, value }])], error: null });
const policyInput = { q: '100', multiplier: '6', modelUpperUsd: '0.05', historyItems: 100, inputBytes: 90000, minCredits: 3,
  stopLoss: { limitUsd: 1000, p: 8, poolSize: 8, uFastUsd: 1, uBigUsd: 5 }, limits: { model: 1, paidTools: 0, freeTools: 0, decisions: 0 } };

afterEach(() => vi.restoreAllMocks());

describe('the overdraft a new turn freezes', () => {
  it('is the saved value: 10, 0 (no overdraft) or anything up to 100', () => {
    const warn = vi.spyOn(logger, 'warn');
    expect(readOverdraftCredits(rows(10))).toBe(10);
    expect(readOverdraftCredits(rows(0))).toBe(0);
    expect(readOverdraftCredits(rows(100))).toBe(100);
    expect(readOverdraftCredits(rows('15'))).toBe(15);
    expect(warn).not.toHaveBeenCalled();
  });

  it('is 10, with a warning that says why, when the setting is missing, unreadable or not usable', () => {
    const warn = vi.spyOn(logger, 'warn');
    expect(readOverdraftCredits(rows())).toBe(10);
    expect(readOverdraftCredits({ data: null, error: new Error('down') })).toBe(10);
    for (const bad of [101, -1, 2.5, 'abc', '', null, { credits: 10 }, true]) expect(readOverdraftCredits(rows(bad)), String(bad)).toBe(10);
    expect(warn.mock.calls.map(call => (call[2] as { reason: string }).reason))
      .toEqual(['missing', 'read_failed', ...Array(8).fill('invalid')]);
    expect(warn).toHaveBeenCalledWith('api', 'billing_overdraft_default_used', { reason: 'missing', overdraftCredits: 10 });
  });

  it('accepts only whole numbers from 0 to 100', () => {
    expect([0, 1, 100, '7', ' 20 '].map(parseOverdraft)).toEqual([0, 1, 100, 7, 20]);
    expect([101, -1, 1.5, '1e2', '0x10', 'NaN', undefined].map(parseOverdraft)).toEqual(Array(7).fill(null));
  });

  it("goes into the turn's policy as read, and a value out of range never does", () => {
    expect(actualPolicy({ ...policyInput, overdraftCredits: 10 })).toMatchObject({ billing: 'actual', overdraftCredits: 10 });
    expect(actualPolicy({ ...policyInput, overdraftCredits: 0 })).toMatchObject({ overdraftCredits: 0 });
    for (const bad of [-1, 101, 2.5]) expect(() => actualPolicy({ ...policyInput, overdraftCredits: bad })).toThrow();
  });
});
