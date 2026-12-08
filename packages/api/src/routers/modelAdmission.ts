/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { router, adminProcedure } from '../trpc';
import { logger } from '../lib/logger';
import { admissionStatus } from '../services/modelAdmission/status';
import { cancelAdmission, estimateAdmission, startAdmission } from '../services/modelAdmission/runner';
import { reasonText } from '../services/modelAdmission/reasons';

/*
 * MODEL-ADMIT: the admin model page's admission button. status lists each model's evidenced profile and the running
 * measurement; estimate shows the highest possible cost before anything is spent; start needs that exact cost confirmed;
 * cancel stops before the next sample. The paid work itself runs in the model-admission cron, never in these requests.
 */
function unavailable(cause: unknown): TRPCError {
  logger.warn('api', 'model_admission_unavailable', { code: cause instanceof Error ? cause.message.slice(0, 64) : 'unknown' });
  return new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: '暂时读不到准入状态，请稍后重试', cause });
}

const modelInput = z.object({ modelId: z.string().uuid() }).strict();

export const modelAdmissionRouter = router({
  status: adminProcedure.query(async ({ ctx }) => {
    try { return await admissionStatus(ctx.supabase); } catch (cause) { throw unavailable(cause); }
  }),

  estimate: adminProcedure.input(modelInput).query(async ({ ctx, input }) => {
    let estimate;
    try { estimate = await estimateAdmission(ctx.supabase, input.modelId); } catch (cause) { throw unavailable(cause); }
    if (!estimate.ok) {
      const freeze = 'callUpperUsd' in estimate && estimate.callUpperUsd
        ? `（单次冻结上界 $${estimate.callUpperUsd}，止损单笔上限 ${estimate.uFastUsd ? `$${estimate.uFastUsd}` : '未设置'}）` : '';
      return { ok: false as const, reason: reasonText(estimate.reason) + freeze };
    }
    return { ok: true as const, model: estimate.route.model, endpointTag: estimate.route.endpointTag, upperUsd: estimate.upperUsd,
      capUsd: estimate.capUsd, maxRunUsd: estimate.maxRunUsd, samples: estimate.samples, callUpperUsd: estimate.callUpperUsd,
      uFastUsd: estimate.uFastUsd,
      blocked: estimate.reason ? reasonText(estimate.reason) : null };
  }),

  start: adminProcedure.input(modelInput.extend({ confirmUsd: z.string().min(1).max(32) }).strict())
    .mutation(async ({ ctx, input }) => {
      let result;
      try {
        result = await startAdmission(ctx.supabase, { modelId: input.modelId, confirmUsd: input.confirmUsd, actorId: ctx.user.id });
      } catch (cause) { throw unavailable(cause); }
      return result.ok ? { ok: true as const, runId: result.runId } : { ok: false as const, reason: reasonText(result.reason) };
    }),

  cancel: adminProcedure.input(z.object({ runId: z.string().uuid() }).strict()).mutation(async ({ ctx, input }) => {
    try { return { ok: await cancelAdmission(ctx.supabase, input.runId) }; } catch (cause) { throw unavailable(cause); }
  }),
});
