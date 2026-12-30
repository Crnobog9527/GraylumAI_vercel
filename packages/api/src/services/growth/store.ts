/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { artworkChoices, artworkPage, artworkReceipt, type artworkHistory, type artworkPicker,
  type artworkPreview, type ArtworkSave } from '../../shared/growth/artwork';
import type { SupabaseClient } from '@supabase/supabase-js';
import { basisDetail, type BasisDetailKey, cancelledRequest, preparation, platformBasisResult, sharedBasisResult,
  legacyPreview, type LegacyConfirm, platformHistory, type PlatformHistoryKey,
  type WorkBasisCommand, type cancelAttempt, type resolveAttempt, type workBasisKey } from '../../shared/growth/workBasis';
import { attemptPage, canvasResults, createdWork, fullReceipt, startPreview, workCanvas,
  type CanvasCommand, type WorkStart, type startCanvas, type receiptKey, type attemptKey } from '../../shared/growth/workCanvas';
import { planCalendar, planReceipt, planReview, type planKey, type planLookup,
  type PlanIntent, type PlanConfirmation } from '../../shared/growth/planChanges';
import { readDayList, dayReceipt, type DayCommand } from '../../shared/growth/dayTasks';
import type { z } from 'zod';
import { reportStrategy, storedReportData } from '../report/strategy';
import { positionView, positionResult, type PositionCommand, type positionInput, type positionLookup } from '../../shared/growth/position';
import { copyReceipt, workCopyResult, type saveCopyInput, type workCopyInput } from '../../shared/growth/workCopy';
import { transitionResult, type TransitionCommand } from '../../shared/growth/transition';
import { receiptPage, type receiptInput, type ReceiptPage } from '../../shared/growth/history';
import { scheduleDraftsOn, workVersionsOn } from '../firstLoopAccess';
import { logger } from '../../lib/logger';
import { swallow } from '../../lib/swallow';
import { simulationReceiptResult, type simulationReceiptInput, type startWorkInput, type simulatePublicationInput,
  type simulateScriptInput } from '../../shared/growth/contract';
import { GROWTH_ERRORS, growthSummary, publicationsPage, type GrowthError, type GrowthSummary, type goalsAcceptInput, type growthSummaryInput,
  type lessonSaveInput, type publicationAttachInput, type publicationRecordInput, type publicationsPageInput, type reviewDecideInput,
  type slotsSaveInput, type slotTakeInput, type trySettleInput } from '../../shared/growth/contract';

/**
 * GROWTH-LOOP (docs/launch/implementation/GROWTH_LOOP_CONTRACT.md): the only code that calls the growth_* database functions. Ownership,
 * versions and repeated requests are decided inside those functions; this file only names them and turns refusals into stable codes.
 */
export class GrowthRefused extends Error {
  constructor(readonly code: GrowthError, readonly revisionRefusal?: 'REPORT_REVISION_STALE' | 'REPORT_REVISION_DECIDED') {
    super(code); this.name = 'GrowthRefused';
  }
}

type Db = Pick<SupabaseClient, 'rpc'>;
type WriteInputs = {
  growth_simulate_script: z.output<typeof simulateScriptInput>;
  growth_start_work: z.output<typeof startWorkInput>;
  growth_simulate_publication: z.output<typeof simulatePublicationInput>;
  growth_save_copy: z.output<typeof saveCopyInput>;
  growth_accept_goals: z.output<typeof goalsAcceptInput>;
  growth_save_slots: z.output<typeof slotsSaveInput>;
  growth_take_slot: z.output<typeof slotTakeInput>;
  growth_record_publication: z.output<typeof publicationRecordInput>;
  growth_attach_post: z.output<typeof publicationAttachInput>;
  growth_decide_review: z.output<typeof reviewDecideInput>;
  growth_settle_try: z.output<typeof trySettleInput>;
  growth_save_lesson: z.output<typeof lessonSaveInput>;
};
export type GrowthWrite = keyof WriteInputs;
/** Ids and new versions only: the page reads the summary again for everything else. */
type WriteResults = {
  growth_simulate_script: { id: string; version: number };
  growth_start_work: { workItemId: string };
  growth_simulate_publication: { publicationId: string };
  growth_save_copy: { id: string; version: number };
  growth_accept_goals: { stageId: string; revision: number; goals: { id: string; platform: string; version: number }[] };
  growth_save_slots: { stageId: string; planRevision: number };
  growth_take_slot: { slotId: string; revision: number; workItemId: string };
  growth_record_publication: { publications: { id: string; platform: string; state: string; revision: number }[] };
  growth_attach_post: { publicationId: string; revision: number; postId: string | null; movedFrom: string | null };
  growth_decide_review: { tryId: string; revision: number; lessonId: string | null; targetSlotId: string | null; targetWorkItemId: string | null };
  growth_settle_try: { tryId: string; revision: number; state: string; lessonId: string | null };
  growth_save_lesson: { lessonId: string; revision: number };
};

const KNOWN: ReadonlySet<string> = new Set(GROWTH_ERRORS);
/** Only the function's name and the database's error code are logged: messages may carry ids or text. */
function refused(call: string, error: { message?: string; code?: string } | null): GrowthRefused {
  if (error?.message && KNOWN.has(error.message)) return new GrowthRefused(error.message as GrowthError);
  if (error?.message === 'REPORT_MEMBERSHIP_REQUIRED') return new GrowthRefused('GROWTH_MEMBERSHIP_REQUIRED');
  if (error?.message === 'REPORT_REVISION_DECIDED' || error?.message === 'REPORT_REVISION_STALE')
    return new GrowthRefused('GROWTH_VERSION_CONFLICT', error.message);
  if (['REPORT_POSITION_PREVIEW_REQUIRED', 'CONTENT_ERASED',
    'REPORT_SOURCE_CONFLICT', 'REPORT_VERSION_CONFLICT', 'REPORT_ALREADY_FINALIZED', 'PUBLISH_MONITOR_ACCOUNT_CONFLICT']
    .includes(error?.message ?? '')) return new GrowthRefused('GROWTH_VERSION_CONFLICT');
  if (error?.message === 'OPC_VERSION_CONFLICT' || error?.message === 'REPORT_ACCOUNT_CONFLICT') return new GrowthRefused('GROWTH_VERSION_CONFLICT');
  if (error?.message === 'PUBLISH_MONITOR_ACCOUNT_CLOSED') return new GrowthRefused('GROWTH_OFF');
  logger.error('api', 'growth_call_failed', { call, errorCode: error?.code?.slice(0, 20) ?? null });
  return new GrowthRefused('GROWTH_UNAVAILABLE');
}

export async function writeGrowth<K extends GrowthWrite>(db: Db, actorId: string, call: K, input: WriteInputs[K]): Promise<WriteResults[K]> {
  const { data, error } = await db.rpc(call, { a: actorId, p: input });
  if (error || !data) throw refused(call, error);
  return data as WriteResults[K];
}

// Detail includes every post in the same snapshot. A separate row-set RPC could be truncated by PostgREST.
export async function readStageHistory<T extends { businessId: string; stage?: { id: string } }>(
  db: Db, actorId: string, call: 'stage_history_list' | 'stage_history_detail' | 'stage_transition_detail' | 'stage_history_receipts',
  input: { businessId: string; stageId?: string; cursor?: string | null; requestId?: string }, schema: z.ZodType<T>,
) {
  const scope = { a: actorId, b: input.businessId };
  const args = call === 'stage_history_list' ? { ...scope, p_cursor: input.cursor ?? null }
    : call !== 'stage_history_receipts' ? { ...scope, sid: input.stageId }
    : { ...scope, sid: input.stageId, p_request: input.requestId ?? null };
  const { data, error } = await db.rpc(call, args);
  if (error) throw refused(call, error);
  const result = schema.safeParse(data);
  if (!result.success || result.data.businessId !== input.businessId || result.data.stage?.id !== input.stageId)
    throw new GrowthRefused('GROWTH_UNAVAILABLE');
  return result.data;
}

export async function readStageReceipts(db: Db, actor: string, input: z.output<typeof receiptInput>): Promise<ReceiptPage> {
  const { businessId, stageId, requestId, position } = input;
  // Position changes and goal writes share growth_position_lock. Read the receipt AFTER observing a
  // replacement so any write that won the lock first is visible. A failed inventory must not hide a receipt.
  const view = position ? await swallow('growth_receipt_position_read_failed',
    positionPreview(db, actor, { businessId, change: { action: 'read' } }), null, { category: 'api' }) : null;
  const page = await readStageHistory(db, actor, 'stage_history_receipts', input, receiptPage);
  if (!view?.enabled || !position || !requestId || page.receipts.length || page.stage.ended ||
      page.stage.revision !== position.expectedRevision) return page;

  const { platform, bindingId, positioningVersionId, expectedVersion } = position;
  const goal = page.goals.find(g => g.current && g.platform === platform);
  if (!goal || goal.version !== expectedVersion || goal.positioningVersionId !== positioningVersionId ||
      !view.goals.some(g => g.stageId === stageId && g.platform === platform && g.id === goal.id &&
        g.brandId === positioningVersionId && g.bindingId === (bindingId ?? null))) return page;

  // Enabling managed positions requires a binding. Restoring a brand or undoing a binding creates
  // a fresh id. An inactive account alone (e.g. an unfinished draft) can recover and proves nothing.
  const accounts = view.accounts.filter(ac => ac.platform === platform);
  const replaced = accounts.length === 1 && accounts[0].bindingId && accounts[0].bindingId !== bindingId;
  return !bindingId || view.brandId !== positioningVersionId || replaced ? { ...page, obsoleteRequestId: requestId } : page;
}

export async function readGrowthSummary(db: Db, actorId: string, input: z.output<typeof growthSummaryInput>): Promise<GrowthSummary> {
  const { data, error } = workVersionsOn()
    ? await db.rpc('growth_work_summary', { a: actorId, b: input.businessId, p_from: input.from ?? null, p_schedule: scheduleDraftsOn() })
    : scheduleDraftsOn()
    ? await db.rpc('growth_schedule_summary', { a: actorId, b: input.businessId, p_from: input.from ?? null })
    : await db.rpc('growth_summary', { a: actorId, b: input.businessId, p_from: input.from, p_engagement: true });
  const parsed = error ? null : growthSummary.safeParse(data);
  if (!parsed?.success) throw refused('growth_summary', error);
  if (!workVersionsOn()) delete parsed.data.independentWorks;
  return parsed.data;
}

export async function readGrowthPublications(db: Db, actorId: string, input: z.output<typeof publicationsPageInput>) {
  const { data, error } = await db.rpc('growth_publications_page',
    { a: actorId, b: input.businessId, p_cursor: input.cursor, p_limit: input.limit });
  const parsed = error ? null : publicationsPage.safeParse(data);
  if (!parsed?.success) throw refused('growth_publications_page', error);
  return parsed.data;
}

// The database stores the pair atomically. Echo only the normalized fields it accepted, even on retry.
// A replay identifies its own version, so callers must never roll a newer local version back to it.
export async function saveWorkCopy(db: Db, actorId: string, input: z.output<typeof saveCopyInput>) {
  const receipt = copyReceipt.safeParse(await writeGrowth(db, actorId, 'growth_save_copy', input));
  if (!receipt.success || receipt.data.version !== input.expectedVersion + 1) throw new GrowthRefused('GROWTH_UNAVAILABLE');
  return {
    ...receipt.data,
    ...(input.title !== undefined && { title: input.title }),
    ...(input.description !== undefined && { description: input.description }),
  };
}

export async function readWorkCopy(db: Db, actorId: string, input: z.output<typeof workCopyInput>) {
  const { data, error } = await db.rpc('growth_work_copy',
    { a: actorId, b: input.businessId, w: input.workItemId, n: input.version ?? null });
  const parsed = error ? null : workCopyResult.safeParse(data);
  if (!parsed?.success) throw refused('growth_work_copy', error);
  return parsed.data;
}

export async function readSimulationReceipt(db: Db, actorId: string, input: z.output<typeof simulationReceiptInput>) {
  const { data, error } = await db.rpc('growth_simulation_receipt',
    { a: actorId, b: input.businessId, p_id: input.publicationId });
  const parsed = error ? null : simulationReceiptResult.safeParse(data);
  if (!parsed?.success) throw refused('growth_simulation_receipt', error);
  return parsed.data;
}

export async function positionPreview(db: Db, actor: string, input: z.output<typeof positionInput>) {
  const { data, error } = await db.rpc('growth_position_preview', { a: actor, p: input });
  const view = positionView.safeParse(data);
  if (error || !view.success || view.data.businessId !== input.businessId) throw refused('growth_position_preview', error);
  return view.data;
}

export async function positionWrite(db: Db, actor: string, input: PositionCommand) {
  let checkedReport;
  if (input.change.action === 'publish') {
    const { executionId, bodyHash } = input.change;
    const { data: doc, error } = await db.rpc('report_document', {
      p_actor_id: actor, p_execution_id: executionId, p_action: 'read',
    });
    if (error || !doc) throw refused('report_document', error);
    if (!doc.finalized && doc.bodyHash === bodyHash)
      checkedReport = storedReportData(await reportStrategy(db, actor, executionId, doc), bodyHash);
  }
  const { data, error } = await db.rpc('growth_position_confirm', { a: actor, p: checkedReport ? { ...input, checkedReport } : input });
  const result = positionResult.safeParse(data);
  if (error || !result.success || result.data.requestId !== input.requestId) throw refused('growth_position_confirm', error);
  return result.data;
}

export async function positionReceipt(db: Db, actor: string, input: z.output<typeof positionLookup>) {
  const { data, error } = await db.rpc('growth_position_receipt', { a: actor, b: input.businessId, req: input.requestId });
  if (data === null && !error) return null;
  const result = positionResult.safeParse(data);
  if (error || !result.success || result.data.requestId !== input.requestId) throw refused('growth_position_receipt', error);
  return result.data;
}

export async function readPreparation(db: Db, actor: string, input: z.output<typeof workBasisKey>) {
  const call = 'growth_target_preparation';
  const { data, error } = await db.rpc(call, { a: actor, b: input.businessId, w: input.workItemId });
  const result = preparation.safeParse(data);
  if (error || !result.success || result.data.workItemId !== input.workItemId ||
    result.data.targets.some(t => t.confirmation && t.confirmation.businessId !== input.businessId)) throw refused(call, error);
  return result.data;
}

export async function updateWorkBasis(db: Db, actor: string, input: WorkBasisCommand) {
  const { scope, ...payload } = input;
  const call = { shared: 'growth_shared_basis', target: 'growth_platform_save', reopen: 'growth_reopen_session' }[scope];
  const { businessId, workItemId, manifestRevision, requestId } = input;
  const p = input.scope === 'reopen' ? { businessId, workItemId, manifestRevision, requestId, deletedSessionId: input.deletedSessionId }
    : scope === 'shared' ? payload : { ...payload, action: 'rebase' };
  const { data, error } = await db.rpc(call, { a: actor, p });
  const result = (scope === 'target' ? platformBasisResult : sharedBasisResult).safeParse(data);
  if (error || !result.success || result.data.manifestRevision !== input.manifestRevision + 1) throw refused(call, error);
  return result.data;
}

export async function updateAttempt(db: Db, actor: string, input: z.output<typeof cancelAttempt | typeof resolveAttempt>) {
  const call = 'event' in input ? 'growth_resolve_target' : 'growth_request_cancel';
  const { data, error } = await db.rpc(call, { a: actor, p: input });
  const result = cancelledRequest.safeParse(data);
  if (error || !result.success || result.data.publicationId !== input.publicationId ||
    result.data.revision !== input.revision + 1) throw refused(call, error);
  return result.data;
}

export async function readBasisDetail(db: Db, actor: string, input: BasisDetailKey) {
  const call = 'growth_basis_detail';
  const { data, error } = await db.rpc(call, { a: actor, p: input });
  const result = basisDetail.safeParse(data);
  if (error || !result.success || result.data.workItemId !== input.workItemId || result.data.targetId !== input.targetId ||
    result.data.previewHash !== input.previewHash) throw refused(call, error);
  return result.data;
}

export async function readPlatformHistory(db: Db, actor: string, input: PlatformHistoryKey) {
  const call = 'growth_platform_history';
  const { data, error } = await db.rpc(call, { a: actor, p: input });
  const result = platformHistory.safeParse(data);
  if (error || !result.success || result.data.workItemId !== input.workItemId ||
    result.data.targetId !== input.targetId || result.data.version !== input.version) throw refused(call, error);
  return result.data;
}

export async function previewLegacyWork(db: Db, actor: string, input: z.output<typeof workBasisKey>) {
  const call = 'growth_legacy_preview';
  const { data, error } = await db.rpc(call, { a: actor, b: input.businessId, w: input.workItemId });
  if (error?.message === 'GROWTH_VERSION_CONFLICT') {
    // A conflict alone does not prove that this actor may enter the mapped work.
    await readPreparation(db, actor, input);
    return { businessId: input.businessId, workItemId: input.workItemId, mapped: true as const };
  }
  const result = legacyPreview.safeParse(data);
  if (error || !result.success || result.data.workItemId !== input.workItemId ||
    result.data.businessId !== input.businessId) throw refused(call, error);
  return result.data;
}

export async function confirmLegacyWork(db: Db, actor: string, input: LegacyConfirm) {
  const call = 'growth_map_direct';
  const { data, error } = await db.rpc(call, { a: actor, p: input });
  if (error || data?.workItemId !== input.workItemId) throw refused(call, error);
  return { workItemId: input.workItemId };
}

export async function readCanvas(db: Db, actor: string, input: z.output<typeof workBasisKey>) {
  const call = 'growth_work_canvas';
  const { data, error } = await db.rpc(call, { a: actor, b: input.businessId, w: input.workItemId });
  const view = workCanvas.safeParse(data);
  if (error || !view.success || view.data.businessId !== input.businessId || view.data.workItemId !== input.workItemId) {
    throw refused(call, error);
  }
  return view.data;
}

export async function targetAttempts(db: Db, actor: string, input: z.output<typeof attemptKey>) {
  const call = 'growth_attempts';
  const { data, error } = await db.rpc(call, { a: actor, b: input.businessId, w: input.workItemId, prior: input.prior });
  const page = attemptPage.safeParse(data);
  if (error || !page.success) throw refused(call, error);
  return page.data;
}

export async function readTargetReceipt(db: Db, actor: string, input: z.output<typeof receiptKey>) {
  const call = 'growth_target_receipt';
  const { data, error } = await db.rpc(call, { a: actor, b: input.businessId, pid: input.publicationId });
  const receipt = fullReceipt.safeParse(data);
  if (error || !receipt.success || receipt.data.workItemId !== input.workItemId || receipt.data.publicationId !== input.publicationId) {
    throw refused(call, error);
  }
  return receipt.data;
}

export async function previewCanvas(db: Db, actor: string, input: WorkStart) {
  const call = 'growth_work_preview';
  const { data, error } = await db.rpc(call, { a: actor, p: input });
  const view = startPreview.safeParse(data);
  if (error || !view.success || view.data.businessId !== input.businessId || view.data.slotId !== (input.slotId ?? null) ||
    view.data.primary !== input.primary || view.data.title !== input.title || view.data.targets.length !== Object.keys(input.forms).length ||
    view.data.targets.some(t => t.form !== input.forms[t.platform])) throw refused(call, error);
  return view.data;
}

export async function createCanvas(db: Db, actor: string, input: z.output<typeof startCanvas>) {
  const call = 'growth_work_create';
  const { work, previewHash, requestId } = input;
  const { data, error } = await db.rpc(call, { a: actor, p: { ...work, previewHash, requestId } });
  const saved = createdWork.safeParse(data);
  if (error || !saved.success) throw refused(call, error);
  return saved.data;
}

export async function changeCanvas(db: Db, actor: string, input: CanvasCommand) {
  const { op, ...payload } = input;
  const call = {
    target: 'growth_target_change', save: 'growth_platform_save', promote: 'growth_share_save', shared: 'growth_edit_shared',
    sync: 'growth_sync_versions', confirm: 'growth_confirm_target', derive: 'growth_derive_work',
  }[op];
  const p = input.op === 'confirm' ? {
    businessId: input.businessId, workItemId: input.workItemId, requestId: input.requestId, manifestRevision: input.manifestRevision,
    targetId: input.targetId, targetRevision: input.targetRevision, selectedId: input.selectedId, batch: input.batch, kind: input.kind,
  } : payload;
  const { data, error } = await db.rpc(call, { a: actor, p });
  const result = canvasResults[op].safeParse(data);
  if (error || !result.success) throw refused(call, error);
  const saved = result.data;
  if (input.op === 'sync' && (!('versions' in saved) || saved.versions.length !== input.targets.length ||
    !input.targets.every(t => saved.versions.some(v => t.targetId === v.targetId && v.revision === t.targetRevision + 1)))) {
    throw refused(call, error);
  }
  if ((input.op === 'save' || input.op === 'target') &&
    (!('revision' in saved) || saved.revision !== input.targetRevision + 1)) throw refused(call, error);
  return saved;
}

export async function confirmTransition(db: Db, actor: string, input: TransitionCommand) {
  const call = 'stage_transition_confirm';
  const { data, error } = await db.rpc(call, { a: actor, p: input });
  const result = transitionResult.safeParse(data);
  if (error || !result.success || result.data.stageId === input.stageId) throw refused(call, error);
  return result.data;
}

/** Schedule v1 stays separate from the existing growth v1 payloads. */
export async function scheduleCall<T>(db: Db, actorId: string, call:
  'growth_schedule_read' | 'growth_schedule_preview' | 'growth_schedule_save' | 'growth_schedule_receipt' |
  'growth_confirm_target' | 'growth_schedule_result',
  input: object, output: z.ZodType<T>) {
  const { data, error } = await db.rpc(call, { a: actorId, p: input });
  const parsed = error ? null : output.safeParse(data);
  if (!parsed?.success) throw refused(call, error);
  return parsed.data;
}

export async function readToday(db: Db, actor: string, businessId: string) {
  const { data, error } = await db.rpc('growth_day_pages', { a: actor, b: businessId, platform_filter: null, history: null, page_offset: null });
  if (error || !Array.isArray(data)) throw refused('growth_day_pages', error);
  let index = 0;
  const list = await readDayList(async () => data[index++]);
  if (index !== data.length || list.businessId !== businessId || list.global[0] !== list.selected[0]) {
    throw new GrowthRefused('GROWTH_UNAVAILABLE');
  }
  return list;
}

export async function applyDay(db: Db, actor: string, input: DayCommand) {
  const { data, error } = await db.rpc('growth_day_apply', { a: actor, p: input });
  if (error) throw refused('growth_day_apply', error);
  const receipt = dayReceipt.parse(data);
  if (receipt.day !== input.day || receipt.op !== input.op) throw new GrowthRefused('GROWTH_UNAVAILABLE');
  return receipt;
}

export async function readDayReceipt(db: Db, actor: string, input: { businessId: string; requestId: string }) {
  const { data, error } = await db.rpc('growth_day_receipt', { a: actor, b: input.businessId, req: input.requestId });
  if (error) throw refused('growth_day_receipt', error);
  return dayReceipt.nullable().parse(data);
}

export async function readPlan(db: Db, actor: string, input: z.output<typeof planKey>) {
  const { data, error } = await db.rpc('growth_plan_calendar', { a: actor, b: input.businessId, sid: input.stageId });
  if (error || data?.businessId !== input.businessId || data?.stageId !== input.stageId) throw refused('growth_plan_calendar', error);
  return planCalendar.parse(data);
}

export async function previewPlan(db: Db, actor: string, input: PlanIntent) {
  // Only return the public diff. The internal preview also contains the source snapshot.
  const { data, error } = await db.rpc('growth_plan_review', { a: actor, p: input });
  if (error || data?.businessId !== input.businessId) throw refused('growth_plan_review', error);
  return planReview.parse(data);
}

export async function confirmPlan(db: Db, actor: string, input: PlanConfirmation) {
  const { data, error } = await db.rpc('growth_plan_confirm', { a: actor, p: input });
  if (error) throw refused('growth_plan_confirm', error);
  return planReceipt.parse(data);
}

export async function readPlanReceipt(db: Db, actor: string, input: z.output<typeof planLookup>) {
  const { data, error } = await db.rpc('growth_plan_receipt', { a: actor, b: input.businessId, req: input.requestId });
  if (error) throw refused('growth_plan_receipt', error);
  return planReceipt.nullable().parse(data);
}

export function artwork(db: Db, actor: string) {
  async function call<T>(name: 'growth_artwork_read' | 'growth_artwork_save', p: object, schema: z.ZodType<T>) {
    const {data,error} = await db.rpc(name, {a:actor,p});
    const parsed = error ? null : schema.safeParse(data);
    if (!parsed?.success) throw refused(name,error);
    return parsed.data;
  }
  const read = 'growth_artwork_read';
  return {
    history: (p:z.output<typeof artworkHistory>) => call(read,{...p,op:'history'},artworkPage),
    choices: (p:z.output<typeof artworkPicker>) => call(read,{...p,op:'choices'},artworkChoices),
    lookup: (requestId:string) => call(read,{requestId,op:'receipt'},artworkReceipt.nullable()),
    save: (p:ArtworkSave) => call('growth_artwork_save',p,artworkReceipt),
    async preview<T>(input:z.output<typeof artworkPreview>, thumbnail:(id:string)=>Promise<T>) {
      const {image,...key} = input;
      const verify = async () => {
        const page = await call(read,{...key,op:'choices',documentId:image.id},artworkChoices);
        const current = page.items[0];
        if (!current || current.id !== image.id || current.version !== image.version ||
          current.accessRevision !== image.accessRevision || current.claimRevision !== image.claimRevision) {
          throw new GrowthRefused('GROWTH_VERSION_CONFLICT');
        }
      };
      await verify();
      const result = await thumbnail(image.id);
      await verify();
      return result;
    },
  };
}
