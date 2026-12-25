/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { TRPCError } from '@trpc/server';
import { protectedProcedure, router } from '../trpc';
import { GrowthRefused, readGrowthPublications, readGrowthSummary, writeGrowth } from '../services/growth/store';
import { readWorkspaceV3Access } from '../services/workspaceV3/access';
import { goalsAcceptInput, growthSummaryInput, lessonSaveInput, publicationAttachInput, publicationRecordInput, publicationsPageInput,
  reviewDecideInput, slotsSaveInput, slotTakeInput, trySettleInput, type GrowthError } from '../shared/growth/contract';

/**
 * GROWTH-LOOP (unfinished): goals, plan slots, publications, review decisions and lessons for the new workspace. Off for everyone who is
 * not on the workspace_v3 list. Writes are only made after the user confirmed them; the coach may suggest, it never calls these itself.
 */
const BAD_REQUEST: ReadonlySet<GrowthError> = new Set(['GROWTH_INPUT_INVALID', 'GROWTH_GOAL_INVALID', 'GROWTH_REASON_REQUIRED',
  'GROWTH_TEXT_NAMES_WORK']);
function toTrpc(cause: unknown): TRPCError {
  const message: GrowthError = cause instanceof GrowthRefused ? cause.code : 'GROWTH_UNAVAILABLE';
  const code = message === 'GROWTH_UNAVAILABLE' ? 'INTERNAL_SERVER_ERROR' : message === 'GROWTH_OFF' ? 'FORBIDDEN'
    : message === 'GROWTH_NOT_FOUND' ? 'NOT_FOUND' : BAD_REQUEST.has(message) ? 'BAD_REQUEST' : 'CONFLICT';
  return new TRPCError({ code, message, cause });
}
const growthProcedure = protectedProcedure.use(async ({ ctx, next }) => {
  const access = ctx.hasSupabaseAdminPrivileges ? await readWorkspaceV3Access(ctx.supabaseAdmin, ctx.profileId) : { enabled: false };
  if (!access.enabled) throw toTrpc(new GrowthRefused('GROWTH_OFF'));
  return next();
});
async function guarded<T>(work: Promise<T>): Promise<T> {
  try { return await work; } catch (cause) { throw toTrpc(cause); }
}

export const growthRouter = router({
  summary: growthProcedure.input(growthSummaryInput)
    .query(({ ctx, input }) => guarded(readGrowthSummary(ctx.supabaseAdmin, ctx.profileId, input))),
  publications: growthProcedure.input(publicationsPageInput)
    .query(({ ctx, input }) => guarded(readGrowthPublications(ctx.supabaseAdmin, ctx.profileId, input))),
  acceptGoals: growthProcedure.input(goalsAcceptInput)
    .mutation(({ ctx, input }) => guarded(writeGrowth(ctx.supabaseAdmin, ctx.profileId, 'growth_accept_goals', input))),
  saveSlots: growthProcedure.input(slotsSaveInput)
    .mutation(({ ctx, input }) => guarded(writeGrowth(ctx.supabaseAdmin, ctx.profileId, 'growth_save_slots', input))),
  takeSlot: growthProcedure.input(slotTakeInput)
    .mutation(({ ctx, input }) => guarded(writeGrowth(ctx.supabaseAdmin, ctx.profileId, 'growth_take_slot', input))),
  recordPublication: growthProcedure.input(publicationRecordInput)
    .mutation(({ ctx, input }) => guarded(writeGrowth(ctx.supabaseAdmin, ctx.profileId, 'growth_record_publication', input))),
  attachPost: growthProcedure.input(publicationAttachInput)
    .mutation(({ ctx, input }) => guarded(writeGrowth(ctx.supabaseAdmin, ctx.profileId, 'growth_attach_post', input))),
  decideReview: growthProcedure.input(reviewDecideInput)
    .mutation(({ ctx, input }) => guarded(writeGrowth(ctx.supabaseAdmin, ctx.profileId, 'growth_decide_review', input))),
  settleTry: growthProcedure.input(trySettleInput)
    .mutation(({ ctx, input }) => guarded(writeGrowth(ctx.supabaseAdmin, ctx.profileId, 'growth_settle_try', input))),
  saveLesson: growthProcedure.input(lessonSaveInput)
    .mutation(({ ctx, input }) => guarded(writeGrowth(ctx.supabaseAdmin, ctx.profileId, 'growth_save_lesson', input))),
});
