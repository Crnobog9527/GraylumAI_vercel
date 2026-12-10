/**
 * Diagnostics Router
 *
 * 系统诊断 tRPC 路由
 * 提供系统健康检查和诊断测试功能
 */

import { router, adminProcedure } from '../trpc';
import { openRouterKeyConfigured } from '../services/models/openRouterKey';
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { DiagnosticsService, type DiagnosticCategory } from '../services/diagnostics';
import { deleteOldDiagnosticResults } from '../services/diagnosticsResults';
import { createSafeInternalError } from '../lib/publicError';
import { logger } from '../lib/logger';

const DIAGNOSTICS_RUN_FAILURE_MESSAGE = '诊断执行失败，请稍后重试';
const DIAGNOSTICS_CLEANUP_FAILURE_MESSAGE = '清理诊断记录失败，请稍后重试';

function logDiagnosticsFallback(message: string, context: Record<string, unknown> = {}) {
  logger.warn('system', message, context);
}

function createSummaryStatsFallback() {
  return {
    total_tests: 0,
    passed_tests: 0,
    failed_tests: 0,
    warning_tests: 0,
    pass_rate: 0,
    avg_latency_ms: 0,
    last_run: null,
  };
}

async function getRecentRunsData(
  supabase: any,
  limit: number,
): Promise<Array<{ batchId: string; runType: string; createdAt: string; testCount: number }>> {
  const { data, error } = await supabase
    .from('diagnostic_results')
    .select('batch_id, run_type, created_at')
    .order('created_at', { ascending: false })
    .limit(limit * 16);

  if (error) {
    logDiagnosticsFallback('diagnostics_recent_runs_failed', { limit, code: error.code ?? null });
    return [];
  }

  const batches = new Map<string, { batchId: string; runType: string; createdAt: string; testCount: number }>();

  for (const row of data ?? []) {
    if (!row.batch_id) continue;

    if (!batches.has(row.batch_id)) {
      batches.set(row.batch_id, {
        batchId: row.batch_id,
        runType: row.run_type,
        createdAt: row.created_at,
        testCount: 1,
      });
    } else {
      const batch = batches.get(row.batch_id)!;
      batch.testCount += 1;
    }
  }

  return Array.from(batches.values()).slice(0, limit);
}

async function getDiagnosticsHealthCheck(supabase: any, supabaseAdmin: any) {
  const checks: Record<string, { ok: boolean; message: string }> = {};

  try {
    const { error } = await supabase.from('profiles').select('id').limit(1);
    checks.database = {
      ok: !error,
      message: error ? '数据库连接异常，请检查服务端日志' : 'OK',
    };
  } catch {
    checks.database = { ok: false, message: '数据库连接异常，请检查服务端日志' };
  }

  try {
    const { data, error } = await supabase
      .from('ai_models')
      .select('id')
      .eq('is_active', 'true')
      .limit(1);
    checks.aiModels = {
      ok: !error && (data?.length ?? 0) > 0,
      message: error
        ? '模型配置读取异常，请检查服务端日志'
        : (data?.length ? 'OK' : '没有启用的 AI 模型'),
    };
  } catch {
    checks.aiModels = { ok: false, message: '模型配置读取异常，请检查服务端日志' };
  }

  // The platform OpenRouter key (admin third-party keys page, OR-1); no environment fallback.
  try {
    const hasApiKey = await openRouterKeyConfigured(supabaseAdmin);
    checks.apiKey = {
      ok: hasApiKey,
      message: hasApiKey
        ? 'OK (已配置)'
        : 'OpenRouter 密钥未填写，请到后台“第三方密钥”页填写',
    };
  } catch {
    checks.apiKey = { ok: false, message: '暂时无法读取第三方密钥状态，请检查服务端日志' };
  }

  const allOk = Object.values(checks).every((check) => check.ok);
  const failedCount = Object.values(checks).filter((check) => !check.ok).length;

  return {
    healthy: allOk,
    status: allOk ? 'healthy' : failedCount > 1 ? 'critical' : 'warning',
    checks,
    timestamp: new Date().toISOString(),
  };
}

export const diagnosticsRouter = router({
  getDashboard: adminProcedure
    .input(z.object({
      summaryHours: z.number().min(1).max(168).default(24),
      recentRunsLimit: z.number().min(1).max(20).default(5),
    }).optional())
    .query(async ({ ctx, input }) => {
      const summaryHours = input?.summaryHours ?? 24;
      const recentRunsLimit = input?.recentRunsLimit ?? 5;

      const service = new DiagnosticsService({
        supabase: ctx.userScopedSupabase,
        supabaseAdmin: ctx.supabaseAdmin,
        userId: ctx.profileId,
      });

      const [latestResults, summaryStats, healthCheck, recentRuns] = await Promise.all([
        service.getLatestResults().catch(() => {
          logDiagnosticsFallback('diagnostics_latest_results_failed');
          return [];
        }),
        service.getSummaryStats(summaryHours).catch(() => {
          logDiagnosticsFallback('diagnostics_summary_stats_failed', { hours: summaryHours });
          return createSummaryStatsFallback();
        }),
        getDiagnosticsHealthCheck(ctx.userScopedSupabase, ctx.supabaseAdmin),
        getRecentRunsData(ctx.supabaseAdmin, recentRunsLimit),
      ]);

      return {
        latestResults,
        summaryStats,
        healthCheck,
        recentRuns,
      };
    }),

  /**
   * 运行所有诊断测试
   */
  runAllTests: adminProcedure
    .input(z.object({
      runType: z.enum(['manual', 'cron', 'ci']).default('manual'),
    }).optional())
    .mutation(async ({ ctx, input }) => {
      const service = new DiagnosticsService({
        supabase: ctx.userScopedSupabase,
        supabaseAdmin: ctx.supabaseAdmin,
        userId: ctx.profileId,
        runType: input?.runType ?? 'manual',
      });

      try {
        const result = await service.runAllTests();
        return result;
      } catch (error) {
        throw createSafeInternalError(error, DIAGNOSTICS_RUN_FAILURE_MESSAGE);
      }
    }),

  /**
   * 运行指定类别的测试
   */
  runCategoryTests: adminProcedure
    .input(z.object({
      category: z.enum(['ai', 'billing']),
      runType: z.enum(['manual', 'cron', 'ci']).default('manual'),
    }))
    .mutation(async ({ ctx, input }) => {
      const service = new DiagnosticsService({
        supabase: ctx.userScopedSupabase,
        supabaseAdmin: ctx.supabaseAdmin,
        userId: ctx.profileId,
        runType: input.runType,
      });

      try {
        const result = await service.runCategoryTests(input.category as DiagnosticCategory);
        return result;
      } catch (error) {
        throw createSafeInternalError(error, DIAGNOSTICS_RUN_FAILURE_MESSAGE);
      }
    }),

  /**
   * 运行单个测试
   */
  runSingleTest: adminProcedure
    .input(z.object({
      testId: z.string(),
    }))
    .mutation(async ({ ctx, input }) => {
      const service = new DiagnosticsService({
        supabase: ctx.userScopedSupabase,
        supabaseAdmin: ctx.supabaseAdmin,
        userId: ctx.profileId,
        runType: 'manual',
      });

      const result = await service.runSingleTest(input.testId);

      if (!result) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `测试 ${input.testId} 不存在`,
        });
      }

      return result;
    }),

  /**
   * 清理旧的诊断记录
   */
  cleanupOldResults: adminProcedure
    .input(z.object({
      daysToKeep: z.number().min(1).max(90).default(30),
    }).optional())
    .mutation(async ({ ctx, input }) => {
      const daysToKeep = input?.daysToKeep ?? 30;

      let deletedCount: number;
      try {
        deletedCount = await deleteOldDiagnosticResults(ctx.supabaseAdmin, daysToKeep);
      } catch (error) {
        throw createSafeInternalError(error, DIAGNOSTICS_CLEANUP_FAILURE_MESSAGE);
      }

      return {
        success: true,
        deletedCount,
        message: `已清理 ${daysToKeep} 天前的诊断记录`,
      };
    }),
});

export default diagnosticsRouter;
