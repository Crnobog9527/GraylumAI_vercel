/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import {
  adminOrderUserLabel, adminOrdersPageCount, adminOrdersPageInput, adminOrdersUserParam, getBillingCycleLabel, getPaymentStatusLabel,
} from './adminOrderView';

describe('admin order paging', () => {
  it('never asks for more than 50 orders', () => {
    expect(adminOrdersPageInput(0)).toEqual({ offset: 0, limit: 20 });
    expect(adminOrdersPageInput(2)).toEqual({ offset: 40, limit: 20 });
    expect(adminOrdersPageInput(1, {}, 500)).toEqual({ offset: 50, limit: 50 });
    expect(adminOrdersPageInput(-3)).toEqual({ offset: 0, limit: 20 });
  });

  it('sends a filter only when there is one, and an account from the address only when it is an account number', () => {
    const user = '0E26A63B-7223-4EA4-AAFC-2A3190C78761';
    expect(adminOrdersPageInput(0, { userId: adminOrdersUserParam(user), search: '  阿甲 ' }))
      .toEqual({ offset: 0, limit: 20, userId: user.toLowerCase(), search: '阿甲' });
    expect(adminOrdersPageInput(0, { userId: adminOrdersUserParam('1 or 1=1'), search: '   ' })).toEqual({ offset: 0, limit: 20 });
    expect(adminOrdersUserParam(null)).toBeNull();
    expect(adminOrdersPageInput(0, { search: 'x'.repeat(100) }).search).toHaveLength(64);
  });

  it('names who placed an order, and says so when the account cannot be read', () => {
    expect(adminOrderUserLabel({ nickname: '阿甲' }, 'a@example.com')).toBe('阿甲（a@example.com）');
    expect(adminOrderUserLabel({ nickname: null }, 'a@example.com')).toBe('a@example.com');
    expect(adminOrderUserLabel(null, '—')).toBe('账号已不存在或读不到');
  });

  it('counts pages', () => {
    expect(adminOrdersPageCount(0)).toBe(1);
    expect(adminOrdersPageCount(20)).toBe(1);
    expect(adminOrdersPageCount(21)).toBe(2);
  });

  it('labels unknown values without inventing a state', () => {
    expect(getBillingCycleLabel(null)).toBe('—');
    expect(getPaymentStatusLabel(null)).toBe('未知');
    expect(getPaymentStatusLabel('paid')).toBe('已付款');
  });
});
