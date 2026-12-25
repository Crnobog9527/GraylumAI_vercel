/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { TRPCError } from '@trpc/server';
import { defaultPublishMonitorEntitlements, pricingEntitlements } from '../membershipEntitlementConfig';

export const planTerms = {
  pro: { monthly: 19900, yearly: 199000, credits: 10000, seconds: 600, percent: 100 },
  gold: { monthly: 59900, yearly: 599000, credits: 30000, seconds: 1800, percent: 90 },
} as const;
export const packTerms = ['2900:2900:0','9900:9900:0','6900:0:0'] as const;
export function isNewPack(row: { price: number; credits_amount: number; bonus_credits?: number | null }) {
  return packTerms.some(s => s === [row.price, row.credits_amount, row.bonus_credits ?? 0].join(':'));
}

// A v2 row is marked by the controlled catalog cutover, never inferred from a level or a price.
export function planDetails(row: Record<string, unknown>) {
  if (row.pricing_version !== 2) return {};
  const level = row.level;
  if (level === 'free') return { pricingVersion: 2, avatarSeconds: 0 };
  if (level !== 'pro' && level !== 'gold') throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR' });
  const t = planTerms[level];
  const required = { monthly_price: t.monthly, yearly_price: t.yearly, monthly_credits: t.credits,
    yearly_credits: t.credits * 12, monthly_bonus_credits: 0, package_discount: t.percent,
    ...pricingEntitlements(level), ...defaultPublishMonitorEntitlements(level) };
  if (Object.entries(required).some(([field,value]) => row[field] !== value)) {
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: '套餐配置不完整，请稍后重试' });
  }
  return { pricingVersion: 2, avatarSeconds: t.seconds };
}

export async function activePacks(rows: { pricing_version?: number }[], db: SupabaseClient | null | undefined) {
  if (!rows.some(row => row.pricing_version === 2)) return false;
  const activation = 'pricing_v2_enabled';
  const flag = await db?.from('system_settings').select('value').eq('key', activation).maybeSingle();
  if (!flag || flag.error || flag.data?.value !== true || !rows.every(row => row.pricing_version === 2)) {
    throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: '套餐服务暂不可用，请稍后重试' });
  }
  return true;
}
