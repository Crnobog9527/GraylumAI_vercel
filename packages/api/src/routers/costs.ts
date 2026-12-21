/**
 * AI Costs Router - AI 成本监控路由
 *
 * 提供 AI 成本追踪和监控的 tRPC 端点
 */

import { router, adminProcedure } from '../trpc';
import { withRealModelUsed } from '../services/modelIdentity/usageAliases';
import { z } from 'zod';
import { createSafeInternalError } from '../lib/publicError';
import { readAllReportRows } from '../services/reportRows';

import {
  costMetricSchema, getCostWindow, buildCostsDashboardFromRows, buildTopUsersFromRows,
  type CostsDashboard, type DashboardRow, type TopUserProfile,
} from '../services/costReport';
export { buildCostOverviewFromRows, buildCostsDashboardFromRows, buildTopUsersFromRows } from '../services/costReport';

const timezoneSchema = z.string().refine((timezone) => {
  try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }); return true; }
  catch { return false; }
}, 'Invalid timezone').default('Asia/Shanghai');

async function requireReportRows<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const result = await readAllReportRows(page);
  if (result.error || !result.data) {
    throw createSafeInternalError(result.error ?? new Error('Invalid report rows'), '读取成本报表失败，请稍后重试');
  }
  return result.data;
}

// ============================================
// Router
// ============================================

export const costsRouter = router({
  getDashboard: adminProcedure
    .input(z.object({
      days: z.number().min(1).max(90).default(7),
      limit: z.number().min(1).max(50).default(10),
      timezone: timezoneSchema,
      metric: costMetricSchema.optional().default('usd'),
    }))
    .query(async ({ ctx, input }): Promise<CostsDashboard> => {
      const now = new Date();
      const window = getCostWindow(now, input.days, input.timezone);
      const queryStartIso = window.rangeStartIso < window.monthStartIso
        ? window.rangeStartIso : window.monthStartIso;
      // MODEL-IDENTITY-GUARD: token_stats stores aliases; reports group by the real model.
      const oldRows = await withRealModelUsed(ctx.supabase, await requireReportRows<DashboardRow>((from, to) => ctx.supabase
        .from('token_stats')
        .select('user_id, model_used, total_credits, total_cost_usd, cached_tokens, input_tokens, created_at')
        .gte('created_at', queryStartIso)
        .order('created_at').order('id').range(from, to)));
      // A core-path turn writes no token_stats: its calls are read from turn_calls (the same row shape), so today's cost is not missing them.
      const turnRows = await requireReportRows<DashboardRow>((from, to) => ctx.supabase
        .rpc('turn_admin_cost_rows', { p_from: queryStartIso, p_to: new Date(now.getTime() + 60_000).toISOString() })
        .order('created_at').order('call_key').range(from, to));
      const rows = [...oldRows, ...turnRows];
      const topUserIds = buildTopUsersFromRows(
        rows.filter((row) => row.created_at >= window.rangeStartIso),
        [],
        input.metric,
        input.limit,
      ).map((user) => user.userId);

      const { data: profileData, error: profileError } = topUserIds.length
        ? await ctx.supabase
            .from('profiles')
            .select('id, email, nickname')
            .in('id', topUserIds)
        : { data: [], error: null };
      if (profileError || !profileData) {
        throw createSafeInternalError(profileError ?? new Error('Invalid profiles'), '读取成本报表失败，请稍后重试');
      }

      return buildCostsDashboardFromRows(rows, (profileData ?? []) as TopUserProfile[], {
        metric: input.metric,
        days: input.days,
        limit: input.limit,
        now,
        timezone: input.timezone,
        ...window,
      });
    }),
});
