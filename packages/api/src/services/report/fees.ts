/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import type { SupabaseClient } from '@supabase/supabase-js';

/** The report's fixed price (0295, Owner 2026-10-17 "报告固定价 500 积分"): an administrator-editable scalar setting. */
export const REPORT_PRICE_KEY = 'report_fixed_price_credits';
export const PRICING_V2_SETTING = 'pricing_v2_enabled';
export const REPORT_V2_PRICE = 1000;
export const DEFAULT_REPORT_PRICE = 500;

/** The price the button shows; the database reads the same row when it holds it, so the two cannot differ. */
export async function reportPrice(admin: SupabaseClient): Promise<number> {
  const row = await admin.from('system_settings').select('value').eq('key', REPORT_PRICE_KEY).maybeSingle();
  if (row.error) throw new Error('REPORT_UNAVAILABLE');
  if (!row.data) return DEFAULT_REPORT_PRICE;
  const parsed = z.coerce.number().int().min(1).max(999999).safeParse(row.data.value);
  if (!parsed.success) throw new Error('REPORT_UNAVAILABLE');
  return parsed.data;
}

export const reportFee = z.object({ credits: z.number().int().positive(), state: z.enum(['held', 'charged', 'refunded']),
  chargedCredits: z.number().int().nonnegative().nullable(), reason: z.string().nullable(), settledAt: z.string().nullable() });
export type ReportFee = z.infer<typeof reportFee>;

/** The report's fixed price (0295) is a whole number of credits, 1–999999: anything else would make every report fail. */
export function validateReportPrice(input: Array<{ key: string; value: unknown }>) {
  for (const setting of input) {
    if (setting.key !== REPORT_PRICE_KEY) continue;
    // Not trimmed: the stored value is what the database reads, so surrounding spaces are refused rather than saved.
    if (!/^[1-9][0-9]{0,5}$/.test(String(setting.value))) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '报告价格要填 1–999999 之间的整数积分' });
    }
  }
}

const allowanceSchema = z.object({ pricingV2: z.boolean(), reservedReportCredits: z.number().int().nonnegative(),
  dailyRemaining: z.number().int().nonnegative().nullable() });

export async function reportOffer(admin: SupabaseClient, actorId: string) {
  const result = await admin.rpc('report_allowance', { p_actor_id: actorId });
  // During the additive migration the old API must keep displaying the old price.
  if (result.error && result.error.code !== 'PGRST202') throw new Error('REPORT_UNAVAILABLE');
  const allowance = result.error ? { pricingV2: false, reservedReportCredits: 0, dailyRemaining: null } : allowanceSchema.parse(result.data);
  return { ...allowance, priceCredits: allowance.pricingV2 ? REPORT_V2_PRICE : await reportPrice(admin) };
}
