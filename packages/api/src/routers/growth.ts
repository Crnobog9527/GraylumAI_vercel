/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { historyListInput, historyList, historyInput, historyDetail, receiptInput } from '../shared/growth/history';
import { transitionCommand, transitionDetail } from '../shared/growth/transition';
import { confirmTransition, readStageHistory, readStageReceipts } from '../services/growth/store';
import { TRPCError } from '@trpc/server';
import { attemptKey, canvasCommand, newWork, receiptKey, startCanvas } from '../shared/growth/workCanvas';
import { changeCanvas, createCanvas, previewCanvas, readCanvas, readTargetReceipt, targetAttempts } from '../services/growth/store';
import { platformHistoryKey, basisDetailKey, cancelAttempt, resolveAttempt, workBasisCommand, workBasisKey } from '../shared/growth/workBasis';
import { readPlatformHistory, readBasisDetail, readPreparation,
  updateAttempt, updateWorkBasis } from '../services/growth/store';
import { positionConfirm, positionInput, positionLookup } from '../shared/growth/position';
import { positionPreview, positionReceipt, positionWrite } from '../services/growth/store';
import { scheduleCall } from '../services/growth/store';
import { scheduleConfirm, scheduleRecovery, scheduleAcknowledgement, scheduleOutcome } from '../shared/growth/schedule';
import { scheduleWindow, schedulePreview, scheduleSave, scheduleLookup,
  scheduleResult, scheduleReview, scheduleReceipt } from '../shared/growth/schedule';
import { dayInput, dayLookup, dayCommand } from '../shared/growth/dayTasks';
import { applyDay, readDayReceipt, readToday } from '../services/growth/store';
import { planKey, planIntent, planConfirmation, planLookup } from '../shared/growth/planChanges';
import { readPlan, previewPlan, confirmPlan, readPlanReceipt } from '../services/growth/store';
import { intakeAllowed, reviewOn, platformAccess, simulationAccountHost, planChangesOn, dayTasksOn, workVersionsOn, positionsOn,
  scheduleDraftsOn, scheduleSimulationOn } from '../services/firstLoopAccess';
import { decideReview, reviewCommand, readReviewResults, reviewResultsInput } from '../services/growth/reviewResults';
import { firstLoopHost } from './firstLoop';
import { startWorkInput, simulatePublicationInput, simulationReceiptInput, simulateScriptInput } from '../shared/growth/contract';
import { protectedProcedure, router } from '../trpc';
import { GrowthRefused, readGrowthPublications, readGrowthSummary, readSimulationReceipt, readWorkCopy,
  saveWorkCopy, writeGrowth } from '../services/growth/store';
import { requireCurrentPositioning, requireGrowthMember } from '../services/growth/admission';
import { readWorkspaceV3Access } from '../services/workspaceV3/access';
import { saveCopyInput, workCopyInput } from '../shared/growth/workCopy';
import { goalsAcceptInput, growthSummaryInput, lessonSaveInput, publicationAttachInput, publicationRecordInput, publicationsPageInput,
  slotsSaveInput, slotTakeInput, trySettleInput, type GrowthError } from '../shared/growth/contract';

/**
 * GROWTH-LOOP (unfinished): goals, plan slots, publications, review decisions and lessons for the new workspace. Off for everyone who is
 * not on the workspace_v3 list. Writes are only made after the user confirmed them; the coach may suggest, it never calls these itself.
 */
const BAD_REQUEST: ReadonlySet<GrowthError> = new Set(['GROWTH_INPUT_INVALID', 'GROWTH_GOAL_INVALID', 'GROWTH_REASON_REQUIRED',
  'GROWTH_TEXT_NAMES_WORK']);
const FORBIDDEN: ReadonlySet<GrowthError> = new Set(['GROWTH_OFF', 'GROWTH_MEMBERSHIP_REQUIRED']);
function toTrpc(cause: unknown): TRPCError {
  const message: GrowthError = cause instanceof GrowthRefused ? cause.code : 'GROWTH_UNAVAILABLE';
  const code = message === 'GROWTH_UNAVAILABLE' ? 'INTERNAL_SERVER_ERROR' : FORBIDDEN.has(message) ? 'FORBIDDEN'
    : message === 'GROWTH_NOT_FOUND' ? 'NOT_FOUND' : BAD_REQUEST.has(message) ? 'BAD_REQUEST' : 'CONFLICT';
  return new TRPCError({ code, message, cause });
}
const growthProcedure = protectedProcedure.use(async ({ ctx, next }) => {
  const access = ctx.hasSupabaseAdminPrivileges ? await readWorkspaceV3Access(ctx.supabaseAdmin, ctx.profileId) : { enabled: false };
  if (!access.enabled) throw toTrpc(new GrowthRefused('GROWTH_OFF'));
  return next();
});
/**
 * Starting something new in the plan (goals, slots, putting a work in, trying an advice) is for members. Keeping the books of what already
 * happened (publications, their numbers, results, lessons) stays open, so a lapsed member can still correct and remove their own records.
 */
const memberProcedure = growthProcedure.use(async ({ ctx, next }) => {
  await guarded(requireGrowthMember(ctx.supabaseAdmin, ctx.profileId));
  return next();
});
async function guarded<T>(work: Promise<T>): Promise<T> {
  try { return await work; } catch (cause) { throw toTrpc(cause); }
}

async function requireIntake(ctx: { supabaseAdmin: Parameters<typeof intakeAllowed>[0]; profileId: string }) {
  if (!await intakeAllowed(ctx.supabaseAdmin, ctx.profileId)) throw toTrpc(new GrowthRefused('GROWTH_OFF'));
}
function requirePlatformAccess() {
  if (!platformAccess()) throw toTrpc(new GrowthRefused('GROWTH_OFF'));
}
function requirePositions() {
  if (!positionsOn()) throw toTrpc(new GrowthRefused('GROWTH_OFF'));
}
const positionMember = memberProcedure.use(async ({ ctx, next }) => {
  requirePositions();
  await requireIntake(ctx);
  return next();
});
// These two finalize existing work with its pinned inputs. Neither accepts account edits.
const adviceOn = () => reviewOn() && process.env.WORKSPACE_REVIEW_ADVICE === '1';
const existingDraft = (action: string) => action === 'review' || action === 'workflow';
function requireCalendar() {
  if (!scheduleDraftsOn()) throw toTrpc(new GrowthRefused('GROWTH_OFF'));
}
// Keep the integration closed until the compatibility release and the database grants have been verified.
function requireWorkVersions() {
  if (!workVersionsOn()) throw toTrpc(new GrowthRefused('GROWTH_OFF'));
}
function requireDayTasks() {
  if (!dayTasksOn()) throw toTrpc(new GrowthRefused('GROWTH_OFF'));
}
function requirePlanChanges() {
  if (!planChangesOn()) throw toTrpc(new GrowthRefused('GROWTH_OFF'));
}
export const growthRouter = router({
  planCalendar: growthProcedure.input(planKey).query(({ ctx, input }) => {
    requirePlanChanges();
    return guarded(readPlan(ctx.supabaseAdmin, ctx.profileId, input));
  }),
  planPreview: memberProcedure.input(planIntent).mutation(({ ctx, input }) => {
    requirePlanChanges();
    return guarded(previewPlan(ctx.supabaseAdmin, ctx.profileId, input));
  }),
  planConfirm: memberProcedure.input(planConfirmation).mutation(({ ctx, input }) => {
    requirePlanChanges();
    return guarded(confirmPlan(ctx.supabaseAdmin, ctx.profileId, input));
  }),
  planReceipt: growthProcedure.input(planLookup).query(({ ctx, input }) => {
    requirePlanChanges();
    return guarded(readPlanReceipt(ctx.supabaseAdmin, ctx.profileId, input));
  }),
  today: growthProcedure.input(dayInput).query(({ ctx, input }) => {
    requireDayTasks();
    return guarded(readToday(ctx.supabaseAdmin, ctx.profileId, input.businessId));
  }),
  dayApply: memberProcedure.input(dayCommand).mutation(({ ctx, input }) => {
    requireDayTasks();
    return guarded(applyDay(ctx.supabaseAdmin, ctx.profileId, input));
  }),
  dayReceipt: growthProcedure.input(dayLookup).query(({ ctx, input }) => {
    requireDayTasks();
    return guarded(readDayReceipt(ctx.supabaseAdmin, ctx.profileId, input));
  }),
  canvas: growthProcedure.input(workBasisKey).query(({ ctx, input }) => {
    requireWorkVersions();
    return guarded(readCanvas(ctx.supabaseAdmin, ctx.profileId, input));
  }),
  canvasPreview: growthProcedure.input(newWork).query(async ({ ctx, input }) => {
    requireWorkVersions();
    if (!input.slotId) await requireIntake(ctx);
    return guarded(previewCanvas(ctx.supabaseAdmin, ctx.profileId, input));
  }),
  createCanvas: memberProcedure.input(startCanvas).mutation(async ({ ctx, input }) => {
    requireWorkVersions();
    if (!input.work.slotId) await requireIntake(ctx);
    return guarded(createCanvas(ctx.supabaseAdmin, ctx.profileId, input));
  }),
  changeCanvas: memberProcedure.input(canvasCommand).mutation(async ({ ctx, input }) => {
    requireWorkVersions();
    if (input.op === 'derive' || (input.op === 'target' && input.active && input.targetRevision === 0)) await requireIntake(ctx);
    return guarded(changeCanvas(ctx.supabaseAdmin, ctx.profileId, input));
  }),
  targetAttempts: growthProcedure.input(attemptKey).query(({ ctx, input }) => {
    requireWorkVersions();
    return guarded(targetAttempts(ctx.supabaseAdmin, ctx.profileId, input));
  }),
  targetReceipt: growthProcedure.input(receiptKey).query(({ ctx, input }) => {
    requireWorkVersions();
    return guarded(readTargetReceipt(ctx.supabaseAdmin, ctx.profileId, input));
  }),
  platformHistory: growthProcedure.input(platformHistoryKey).query(({ ctx, input }) => {
    requireWorkVersions();
    return guarded(readPlatformHistory(ctx.supabaseAdmin, ctx.profileId, input));
  }),
  basisDetail: growthProcedure.input(basisDetailKey).query(({ ctx, input }) => {
    requireWorkVersions();
    return guarded(readBasisDetail(ctx.supabaseAdmin, ctx.profileId, input));
  }),
  preparation: growthProcedure.input(workBasisKey).query(({ ctx, input }) => {
    requireWorkVersions();
    return guarded(readPreparation(ctx.supabaseAdmin, ctx.profileId, input));
  }),
  changeWorkBasis: memberProcedure.input(workBasisCommand).mutation(({ ctx, input }) => {
    requireWorkVersions();
    return guarded(updateWorkBasis(ctx.supabaseAdmin, ctx.profileId, input));
  }),
  requestCancellation: growthProcedure.input(cancelAttempt).mutation(({ ctx, input }) => {
    requireWorkVersions();
    return guarded(updateAttempt(ctx.supabaseAdmin, ctx.profileId, input));
  }),
  resolveAttempt: memberProcedure.input(resolveAttempt).mutation(({ ctx, input }) => {
    requireWorkVersions();
    return guarded(updateAttempt(ctx.supabaseAdmin, ctx.profileId, input));
  }),
  scheduleRead: growthProcedure.input(scheduleWindow).query(async ({ ctx, input }) => {
    requireCalendar();
    const result = await guarded(scheduleCall(ctx.supabaseAdmin, ctx.profileId, 'growth_schedule_read', input, scheduleResult));
    return input.simulation ? { ...result, canSimulate: scheduleSimulationOn() } : result;
  }),
  scheduleConfirm: memberProcedure.input(scheduleConfirm).mutation(({ ctx, input }) => {
    requireCalendar();
    if (!scheduleSimulationOn()) throw toTrpc(new GrowthRefused('GROWTH_OFF'));
    const { confirmed, ...proposal } = input;
    if (!confirmed) throw toTrpc(new GrowthRefused('GROWTH_INPUT_INVALID'));
    return guarded(scheduleCall(ctx.supabaseAdmin, ctx.profileId, 'growth_confirm_target',
      { ...proposal, kind: 'schedule' }, scheduleAcknowledgement));
  }),
  scheduleResult: growthProcedure.input(scheduleRecovery).query(async ({ ctx, input }) => {
    requireCalendar();
    const result = await guarded(scheduleCall(ctx.supabaseAdmin, ctx.profileId, 'growth_schedule_result', input, scheduleOutcome));
    if (result && (result.workItemId !== input.workItemId || result.targetId !== input.targetId)) {
      throw toTrpc(new GrowthRefused('GROWTH_UNAVAILABLE'));
    }
    return result;
  }),
  schedulePreview: memberProcedure.input(schedulePreview).mutation(({ ctx, input }) => {
    requireCalendar();
    return guarded(scheduleCall(ctx.supabaseAdmin, ctx.profileId, 'growth_schedule_preview', input, scheduleReview));
  }),
  scheduleSave: memberProcedure.input(scheduleSave).mutation(({ ctx, input }) => {
    requireCalendar();
    return guarded(scheduleCall(ctx.supabaseAdmin, ctx.profileId, 'growth_schedule_save', input, scheduleReceipt));
  }),
  scheduleReceipt: growthProcedure.input(scheduleLookup).query(({ ctx, input }) => {
    requireCalendar();
    return guarded(scheduleCall(ctx.supabaseAdmin, ctx.profileId, 'growth_schedule_receipt', input, scheduleReceipt.nullable()));
  }),
  positionPreview: growthProcedure.input(positionInput).query(async ({ ctx, input }) => {
    const change = input.change;
    if (change.action === 'read') {
      requirePlatformAccess();
      const view = await guarded(positionPreview(ctx.supabaseAdmin, ctx.profileId, input));
      return { ...view, intakeClosed: !await intakeAllowed(ctx.supabaseAdmin, ctx.profileId) };
    }
    if (!existingDraft(change.action) && (change.action !== 'publish' || change.include.length)) {
      requirePlatformAccess();
      await requireIntake(ctx);
    }
    return guarded(positionPreview(ctx.supabaseAdmin, ctx.profileId, input));
  }),
  positionConfirm: memberProcedure.input(positionConfirm.refine(p => !['publish', 'read'].includes(p.change.action) && !existingDraft(p.change.action)))
    .mutation(async ({ ctx, input }) => {
      requirePlatformAccess();
      await requireIntake(ctx);
      return guarded(positionWrite(ctx.supabaseAdmin, ctx.profileId, input));
    }),
  // A completed, already paid report keeps its original finalize permission after expiry.
  positionPublish: growthProcedure.input(positionConfirm.refine(p => p.change.action === 'publish' || existingDraft(p.change.action)))
    .mutation(async ({ ctx, input }) => {
      // Closing the experiment must not strand a paid report. No optional account edits while closed.
      if (input.change.action === 'publish' && input.change.include.length) {
        requirePlatformAccess();
        await requireIntake(ctx);
      }
      return guarded(positionWrite(ctx.supabaseAdmin, ctx.profileId, input));
    }),
  positionReceipt: growthProcedure.input(positionLookup)
    .query(({ ctx, input }) => guarded(positionReceipt(ctx.supabaseAdmin, ctx.profileId, input))),
  startWork: memberProcedure.input(startWorkInput)
    .mutation(({ ctx, input }) => {
      if (input.bindingId) requirePlatformAccess();
      return guarded(writeGrowth(ctx.supabaseAdmin, ctx.profileId, 'growth_start_work', input));
    }),
  simulateScript: memberProcedure.input(simulateScriptInput)
    .mutation(({ ctx, input }) => {
      if (!firstLoopHost()) throw toTrpc(new GrowthRefused('GROWTH_OFF'));
      return guarded(writeGrowth(ctx.supabaseAdmin, ctx.profileId, 'growth_simulate_script', input));
    }),
  simulatePublication: memberProcedure.input(simulatePublicationInput)
    .mutation(({ ctx, input }) => {
      if (!firstLoopHost()) throw toTrpc(new GrowthRefused('GROWTH_OFF'));
      return guarded(writeGrowth(ctx.supabaseAdmin, ctx.profileId, 'growth_simulate_publication', input));
    }),
  simulationReceipt: growthProcedure.input(simulationReceiptInput)
    .query(({ ctx, input }) => guarded(readSimulationReceipt(ctx.supabaseAdmin, ctx.profileId, input))),
  workCopy: growthProcedure.input(workCopyInput)
    .query(({ ctx, input }) => guarded(readWorkCopy(ctx.supabaseAdmin, ctx.profileId, input))),
  saveCopy: memberProcedure.input(saveCopyInput)
    .mutation(({ ctx, input }) => guarded(saveWorkCopy(ctx.supabaseAdmin, ctx.profileId, input))),
  summary: growthProcedure.input(growthSummaryInput)
    .query(async ({ ctx, input }) => {
      const facts = await guarded(readGrowthSummary(ctx.supabaseAdmin, ctx.profileId, input));
      if (planChangesOn() && facts.bindings) facts.planActorId = ctx.profileId;
      if (dayTasksOn() && facts.bindings) facts.dayActorId = ctx.profileId;
      // The position editor also checks its own intake on read.
      const summary = platformAccess() ? { ...facts, positionAvailable: true,
        intakeClosed: !positionsOn() || !await intakeAllowed(ctx.supabaseAdmin, ctx.profileId) } : facts;
      return reviewOn() ? { ...summary, reviewAvailable: true } : summary;
    }),
  reviewResults: growthProcedure.input(reviewResultsInput).query(({ ctx, input }) =>
    reviewOn() ? guarded(readReviewResults(ctx.supabaseAdmin, ctx.profileId, input, adviceOn())) : null),
  publications: growthProcedure.input(publicationsPageInput)
    .query(({ ctx, input }) => guarded(readGrowthPublications(ctx.supabaseAdmin, ctx.profileId, input))),
  acceptGoals: memberProcedure.input(goalsAcceptInput)
    .mutation(({ ctx, input }) => {
      if (input.goals.some(goal => goal.bindingId)) requirePlatformAccess();
      const command = input.stage.number === 1 && input.goals.some(g => g.platform === 'youtube' && !g.bindingId)
        && simulationAccountHost() ? { ...input, simulationActor: ctx.profileId } : input;
      return guarded(requireCurrentPositioning(ctx.supabaseAdmin, ctx.profileId, input)
        .then(() => writeGrowth(ctx.supabaseAdmin, ctx.profileId, 'growth_accept_goals', command)));
    }),
  saveSlots: memberProcedure.input(slotsSaveInput)
    .mutation(({ ctx, input }) => guarded(writeGrowth(ctx.supabaseAdmin, ctx.profileId, 'growth_save_slots', input))),
  takeSlot: memberProcedure.input(slotTakeInput)
    .mutation(({ ctx, input }) => guarded(writeGrowth(ctx.supabaseAdmin, ctx.profileId, 'growth_take_slot', input))),
  recordPublication: growthProcedure.input(publicationRecordInput)
    .mutation(({ ctx, input }) => guarded(writeGrowth(ctx.supabaseAdmin, ctx.profileId, 'growth_record_publication', input))),
  attachPost: growthProcedure.input(publicationAttachInput)
    .mutation(({ ctx, input }) => guarded(writeGrowth(ctx.supabaseAdmin, ctx.profileId, 'growth_attach_post', input))),
  decideReview: memberProcedure.input(reviewCommand)
    .mutation(({ ctx, input }) => guarded(decideReview(ctx.supabaseAdmin, ctx.profileId, input, adviceOn()))),
  settleTry: growthProcedure.input(trySettleInput)
    .mutation(({ ctx, input }) => guarded(writeGrowth(ctx.supabaseAdmin, ctx.profileId, 'growth_settle_try', input))),
  stageList: growthProcedure.input(historyListInput)
    .query(({ ctx, input }) => guarded(readStageHistory(ctx.supabaseAdmin, ctx.profileId, 'stage_history_list', input, historyList))),
  stageDetail: growthProcedure.input(historyInput)
    .query(({ ctx, input }) => guarded(readStageHistory(ctx.supabaseAdmin, ctx.profileId, 'stage_history_detail', input, historyDetail))),
  transitionDetail: growthProcedure.input(historyInput).query(({ ctx, input }) => {
    requirePositions();
    return guarded(readStageHistory(ctx.supabaseAdmin, ctx.profileId, 'stage_transition_detail', input, transitionDetail));
  }),
  transitionConfirm: positionMember.input(transitionCommand)
    .mutation(({ ctx, input }) => guarded(confirmTransition(ctx.supabaseAdmin, ctx.profileId, input))),
  stageReceipts: growthProcedure.input(receiptInput)
    .query(({ ctx, input }) => guarded(readStageReceipts(ctx.supabaseAdmin, ctx.profileId, input))),
  saveLesson: growthProcedure.input(lessonSaveInput)
    .mutation(({ ctx, input }) => guarded(writeGrowth(ctx.supabaseAdmin, ctx.profileId, 'growth_save_lesson', input))),
});
