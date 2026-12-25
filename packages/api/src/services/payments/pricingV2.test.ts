/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { planDetails, isNewPack } from './pricingV2';

describe('pricing cutover', () => {
  it('leaves existing rows alone', () => expect(planDetails({ level: 'gold' })).toEqual({}));
  it.each([['pro',19900,10000,600,100,30],['gold',59900,30000,1800,90,90]] as const)(
    'rejects inconsistent %s entitlements', (level,monthly,credits,seconds,percent,days) => {
      const gold = level === 'gold';
      const row = { level, pricing_version: 2, monthly_price: monthly, yearly_price: monthly*10,
        monthly_credits: credits, yearly_credits: credits*12, monthly_bonus_credits: 0, package_discount: percent,
        allow_publish: true, allow_weekly_auto_review: gold, allow_benchmark_monitor: gold,
        allow_fusion_review: gold, allow_fusion_compare: gold, own_data_window_days: days };
      expect(planDetails(row).avatarSeconds).toBe(seconds);
      expect(() => planDetails({ ...row, allow_fusion_review: !gold })).toThrow();
      expect(() => planDetails({ ...row, monthly_price: 2900 })).toThrow();
    });
  it('does not exchange duration for credits', () => {
    expect(isNewPack({ price: 6900, credits_amount: 0 })).toBe(true);
    expect(isNewPack({ price: 6900, credits_amount: 6900 })).toBe(false);
  });
});
