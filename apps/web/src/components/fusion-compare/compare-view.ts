/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */

/** What the picker gets from fusionCompare.options (FUSION-COMPARE §3.3, §4). */
export type CompareOptions = { enabled: false; reason: 'disabled' | 'plan' } | { enabled: true;
  models: Array<{ id: string; name: string }>; defaultModelIds: string[]; minModels: number; maxModels: number; usable: boolean };
type Picker = Extract<CompareOptions, { enabled: true }>;

/** Opening the picker: the administrator's default group, limited to models still offered and to the maximum.
 * A default model that is no longer offered is simply not ticked; nothing is picked in its place (§3.3). */
export function initialPick(options: Pick<Picker, 'models' | 'defaultModelIds' | 'maxModels'>): string[] {
  const offered = new Set(options.models.map(model => model.id));
  return options.defaultModelIds.filter(id => offered.has(id)).slice(0, options.maxModels);
}

/** Ticking or unticking one model; ticking past the maximum does nothing (the box is disabled anyway). */
export function togglePick(picked: string[], id: string, maxModels: number): string[] {
  if (picked.includes(id)) return picked.filter(value => value !== id);
  return picked.length >= maxModels ? picked : [...picked, id];
}

/** The line under the picker and whether "开始对比" can be pressed. */
export function pickStatus(picked: string[], options: Pick<Picker, 'minModels' | 'maxModels'>):
  { ready: boolean; hint: string } {
  if (picked.length < options.minModels) return { ready: false, hint: `请再勾选 ${options.minModels - picked.length} 个模型` };
  if (picked.length > options.maxModels) return { ready: false, hint: `最多同时对比 ${options.maxModels} 个模型` };
  return { ready: true, hint: `已选 ${picked.length} 个，最多 ${options.maxModels} 个` };
}

/** Server refusals in plain words (§4 拒绝代号). Unknown codes never show the raw message. */
const REFUSALS: Record<string, string> = {
  FUSION_COMPARE_DISABLED: '多模型对比暂时没有开放。',
  FUSION_COMPARE_FORBIDDEN: '多模型对比是 Gold 会员功能，升级后即可使用。',
  FUSION_MEMBERSHIP_REQUIRED: '多模型对比是 Gold 会员功能，升级后即可使用。',
  FUSION_COMPARE_TOO_FEW: '勾选的模型太少，请再选几个。',
  FUSION_COMPARE_TOO_MANY: '勾选的模型超过了上限，请取消几个。',
  FUSION_COMPARE_MODEL_NOT_ALLOWED: '有模型已经不能用于对比，请重新打开对比再选。',
  FUSION_COMPARE_INPUT_TOO_LARGE: '这次的内容太长，有模型放不下。请缩短问题，或取消勾选放不下的模型后再试。',
  FUSION_BUDGET_EXCEEDED: '这次对比超过了单次上限，请少选几个模型。',
  FUSION_COMPARE_PRICE_CHANGED: '模型价格刚刚有变化，请重新确认预计消耗后再开始。',
  FUSION_COMPARE_ACTIVE: '上一个多模型任务还在进行，结束后再开始新的对比。',
  FUSION_COMPARE_BREAKER: '多模型对比暂时不可用，请稍后再试。',
  FUSION_COMPARE_SESSION_BUSY: '这个对话正在回答上一条消息，等它结束后再开始对比。',
  FUSION_COMPARE_STALE: '对话刚刚有了新内容，请重新开始对比。',
  FUSION_COMPARE_ADOPTED: '这次对比已经采用过一个回答了。',
  FUSION_COMPARE_SESSION_GONE: '这个对话已经删除。',
  FUSION_COMPARE_SKILL_INVALID: '当前使用的技能已经不可用，请重新选择技能。',
  FUSION_COMPARE_REFERENCES_UNSUPPORTED: '多模型对比暂时不能带 @ 引用的资料，请去掉引用后再试。',
  FUSION_COMPARE_REQUEST_CONFLICT: '请求有冲突，请重新开始对比。',
  FUSION_COMPARE_ENDED: '这次对比已经结束。',
  POSITIONING_REQUIRED: '先完成账号定位，再使用这个功能。',
  // The turn path's own refusals (POST /api/turn/compare): nothing was frozen when one of these comes back.
  TURN_INSUFFICIENT_CREDITS: '余额不够这次对比的上限，充值后再点一次开始。',
  // turn_fusion_open: the columns' upper bounds together are above one compare's 500-credit limit (nothing was frozen).
  TURN_COMPARE_LIMIT: '这次对比的预计消耗超过了单次 500 积分的上限，没有开始，也没有扣费。请少选几个模型，或缩短问题后再试。',
  TURN_CONTENT_BLOCKED: '这个问题不符合使用规范，没有开始对比，也没有扣费。请修改后再试。',
  TURN_RATE_LIMITED: '操作太频繁，请稍后再试。',
  TURN_NEW_CALLS_PAUSED: '服务暂时暂停了新请求，请稍后再试。',
  TURN_LIMIT_UNAVAILABLE: '暂时无法确认用量，请稍后再试。',
  TURN_SESSION_BUSY: '这个对话正在回答上一条消息，等它结束后再开始对比。',
  TURN_INPUT_TOO_LARGE: '这次的内容太长，有模型放不下。请缩短问题，或取消勾选放不下的模型后再试。',
  TURN_CORE_DISABLED: '对话服务正在切换，请刷新页面后再试。',
  TURN_UNAUTHENTICATED: '登录已过期，请重新登录后再试。',
  TURN_CREDIT_ACCOUNT_REVIEW: '你的积分账户状态需要我们核对，这次对比没有开始，也没有扣费。请提交工单，我们帮你处理。',
  TURN_REQUEST_REPLAYED: '这次对比已经开始过了，请在对话里查看。',
};
export function compareErrorText(error: unknown): string {
  const message = error && typeof error === 'object' && 'message' in error ? String((error as { message: unknown }).message) : '';
  return REFUSALS[message] ?? '多模型对比暂时出了点问题，请稍后再试。';
}
/** A refusal the server states with a compare/report/positioning code: the request was not admitted, so its id is spent.
 * An "unavailable" code (database or settings read) is not one: the server keeps that request's record recoverable by its id. */
/** Codes after which the server keeps the request's record (or group) recoverable by the same request id (compareStart KEEP_RECORD):
 * the id must be kept so the next click replays that request, never replaced by a new one that would meet FUSION_COMPARE_ACTIVE. */
const RECOVERABLE = new Set(['FUSION_COMPARE_ACTIVE', 'FUSION_COMPARE_DENIED', 'FUSION_COMPARE_ENDED', 'FUSION_COMPARE_REQUEST_CONFLICT',
  'FUSION_GROUP_CONFLICT', 'BILL2_REQUEST_CONFLICT', 'FUSION_ADMISSION_UNAVAILABLE']);
export const isDefiniteRefusal = (error: unknown) => {
  const code = error && typeof error === 'object' && 'message' in error ? String((error as { message: unknown }).message) : '';
  return !RECOVERABLE.has(code) && (/^(FUSION|REPORT)_(?![A-Z_]*UNAVAILABLE)[A-Z_]+$|^POSITIONING_REQUIRED$/.test(code)
    || /^TURN_(?!LOST$|REQUEST_REPLAYED$|[A-Z_]*UNAVAILABLE$)[A-Z_]+$/.test(code));
};
export const isUpgradeRefusal = (error: unknown) => /FUSION_COMPARE_FORBIDDEN|FUSION_MEMBERSHIP_REQUIRED/
  .test(error && typeof error === 'object' && 'message' in error ? String((error as { message: unknown }).message) : '');

/** One column as the read returns it (fusion_compare_read). */
export type ReadColumn = { column: number; runId: string; modelId: string; body: string | null;
  billing?: { state?: string; reservedCredits?: number | null; chargedCredits?: number | null; closed?: boolean;
    outcome?: string | null; netChargedCredits?: number | null } | null;
  call: { callId: string; state: string; dispatched: boolean; settled?: boolean; verdict: string | null; inFlight?: boolean } | null };
export type ColumnPhase = 'queued' | 'streaming' | 'done' | 'failed' | 'pending' | 'settling' | 'stopped';

/** What a column shows (§3.5, §4.4 three outcomes): an answer, a confirmed failure (free), a result being checked (its hold kept),
 * or stopped. `streaming` is only ever set by the page while its own request runs. */
export function columnPhase(column: ReadColumn, compareState: string): ColumnPhase {
  const settled = billingSettled(column);
  // Nothing is final until BILL2 settles the column's run: a saved answer or a verdict whose settlement failed or whose provider
  // cost is still pending keeps its hold (and recovery may still charge it), and adoption is refused for an unsettled call. So a
  // dispatched column is `pending` until its billing settles, even after dispatch is closed. A usable answer whose run has not settled
  // is `settling` ("积分结算中"): its result is known, only the settlement is outstanding (a failed one is finished by the daily
  // recovery), and it is not adoptable yet.
  if (column.call?.dispatched && !settled) return column.call.verdict === 'usable' ? 'settling' : 'pending';
  if (column.call?.verdict === 'usable' || (column.body && column.call?.verdict === null)) return 'done';
  // A stop after dispatch settles at the known usage (it can charge); the card must not call it free (see stoppedLabel).
  if (column.call?.verdict === 'user_stopped') return 'stopped';
  if (column.call?.verdict) return 'failed';
  if (settled) return column.call?.dispatched ? 'failed' : 'stopped';
  return compareState === 'stopped' ? 'stopped' : 'queued';
}

/** "待核对，暂时冻结 N 积分" (§4.4): the hold kept for a column whose result is unknown. */
export const billingSettled = (column: ReadColumn) => column.billing?.closed === true
  && (column.billing.state === 'settled' || column.billing.state === 'refunded');
export const heldCredits = (column: ReadColumn) => billingSettled(column) ? 0
  : Math.max(0, (column.billing?.reservedCredits ?? 0) - (column.billing?.chargedCredits ?? 0));
export const chargedCredits = (column: ReadColumn) => column.billing?.netChargedCredits ?? column.billing?.chargedCredits ?? 0;

/** The label of a stopped column: one stopped after dispatch is charged for what was already used, so it never says "free". */
export const stoppedLabel = (column: ReadColumn) =>
  chargedCredits(column) > 0 ? `已停止，按已生成部分计费 ${chargedCredits(column)} 积分` : '已停止，不收费';

/** The compare is over only when every column's billing has settled: a stopped compare may still hold credits for a dispatched
 * column whose cost is not confirmed, so its totals are not final yet. */
export const allSettled = (columns: readonly ReadColumn[]) => columns.every(billingSettled);

/** One snapshot for the displayed columns and total, including any recorded compensation. */
export const totalChargedCredits = (columns: readonly ReadColumn[]) =>
  columns.reduce((total, column) => total + chargedCredits(column), 0);
