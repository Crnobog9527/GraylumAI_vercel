/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createElement } from "react";
import { CHAT_ACTION, type ChatNotice } from "@/components/chat/ChatInlineNotice";
import { livePhaseNotice, type ReplyNotice } from "./agent-turn-display";
import { OPENING_OFFER_NOTICE } from "./opening-intent";
import { STOPPED_NOTICE, UNORGANIZED_NOTICE, stopSaving } from "./stop-reply";
export { useOpeningFailureNotice } from "./opening-notice";

/** The failed explicit retry of a retained request; the retry notice already says the same. */
export const RETRY_PENDING_NOTICE = "原请求仍未确认结果，已继续保留。请稍后再点“重试”，不会重复发送或重复扣费。";

/** A user action that failed with no more specific notice (page.tsx run()). */
export const RUN_FAILED_NOTICE = "操作未完成或版本已变化。编辑已保留；请重新读取状态，确认当前版本后再操作。";

type Action = { onClick: () => void; disabled?: boolean };

/**
 * Notices under the last mentor turn, in the conversation: stream progress (with 停止 while it can be stopped), the pending reply,
 * unsaved form edits, the retry of a retained request, and the page's error and notice.
 * One event is one notice: "正在回复…" only when no open turn or live stream already says so,
 * and an error is not repeated under its retry notice or under the last turn that already shows it.
 */
export function mentorTailNotices(ctx: {
  livePhase: string | null;
  /** 停止 for the live reply (use-live-reply.ts), or null. */
  stop?: Action | null;
  replying: boolean;
  /** The last turn already shows its own state notice (for example 正在回复…). */
  lastTurnOpen: boolean;
  /** Text of the last turn's own notice; an error it already shows is not repeated here. */
  lastTurnText?: string;
  saving: boolean;
  recovery: (Action & { readable: boolean }) | null;
  /** A step the Agent has not opened yet: the user starts it (and pays for it) with this click. */
  opening?: Action | null;
  last?: { kind: string; failureCode: string | null; chargedCredits: number | null } | null;
  error: string;
  notice: string;
  freeError: string;
}): ChatNotice[] {
  const notices: ChatNotice[] = [];
  if (ctx.livePhase) {
    const incomplete = ctx.livePhase === "incomplete" || ctx.livePhase === "stop_unconfirmed";
    // While the coach writes (phase mentor) its bubble already spins: this line holds 停止 without a third spinner.
    notices.push({ id: "live", tone: incomplete ? "warning" : "status", busy: !incomplete && ctx.livePhase !== "mentor", text: livePhaseNotice(ctx.livePhase),
      ...(ctx.stop && !incomplete ? { actions: [{ label: CHAT_ACTION.stop, ...ctx.stop }] } : {}) });
  } else if (ctx.replying && !ctx.lastTurnOpen) notices.push({ id: "replying", tone: "status", busy: true, text: "正在回复…" });
  if (ctx.saving) notices.push({ id: "saving", tone: "status", text: "正在保存最新修改。保存完成前不会确认步骤或采用计划。" });
  if (ctx.recovery)
    notices.push({ id: "recovery", tone: "warning", label: "恢复提示",
      text: ctx.recovery.readable ? "上一条回复还没确认完成，原请求已保留，重试不会重复扣费。" : "上一条请求无法读取，原始记录已保留。",
      actions: [{ label: CHAT_ACTION.retry, onClick: ctx.recovery.onClick, disabled: ctx.recovery.disabled }] });
  const interrupted = ctx.last?.kind === "mentor" && ctx.last.failureCode === "recovery_interrupted";
  if (ctx.opening && !ctx.recovery && !ctx.replying && !ctx.livePhase)
    notices.push({ id: "opening-offer", tone: "status", text: interrupted
      ? "上一次回复中断，没有保存到对话和清单。" + (ctx.last?.chargedCredits === 0 ? "上次未扣积分。" : "") + "点“开始这一步”重新提问，会按新一轮计费。"
      : OPENING_OFFER_NOTICE,
      actions: [{ label: "开始这一步", onClick: ctx.opening.onClick, disabled: ctx.opening.disabled }] });
  const shownByTurn = Boolean(ctx.error && ctx.lastTurnText?.split("\n").includes(ctx.error));
  // Under the retry of a retained request, an unspecific failure of the same send says nothing more (Owner 2026-12-07: two notices).
  const saidByRetry = ctx.recovery && [RETRY_PENDING_NOTICE, RUN_FAILED_NOTICE].includes(ctx.error);
  if (ctx.error && !shownByTurn && !saidByRetry) notices.push({ id: "error", tone: "error", text: ctx.error });
  if (ctx.notice) notices.push({ id: "notice", tone: "warning", text: ctx.notice });
  if (ctx.freeError) notices.push({ id: "free", tone: "error", text: ctx.freeError });
  return notices;
}

/** The notice under one mentor turn; a turn that stopped advancing carries its "重试". */
export function mentorTurnNotice(id: string, reply: ReplyNotice | undefined, stalled: Action | null): ChatNotice | null {
  const base = reply ?? (stalled ? { tone: "warning" as const, text: "回复暂未完成，请继续核对。" } : null);
  if (!base) return null;
  // Only this stopped-result notice has a required two-line layout; other notices keep their normal wrapping.
  const text = base.text.includes(STOPPED_NOTICE + "\n" + UNORGANIZED_NOTICE)
    ? createElement("span", { style: { whiteSpace: "pre-line" } }, base.text) : base.text;
  return { id, ...base, text, ...(stalled ? { actions: [{ label: CHAT_ACTION.retry, ...stalled }] } : {}) };
}

/**
 * The session's open turn that stopped advancing and needs the user's "重试". A turn the user
 * stopped is still saving what was shown (stop-reply.ts): it offers no retry.
 */
export function turnNeedsRetry(execution: Parameters<typeof stopSaving>[0] & { state: string }, stale?: boolean) {
  // A reloaded page waits REOPEN_GRACE_MS (mentor-turn-steps.tsx) for a still-advancing turn; after it, `running` may retry too.
  if (stale === false && ["prepared", "running"].includes(execution.state)) return false;
  const open = stale ? ["completed", "cancelled"] : ["completed", "cancelled", "running"];
  return !open.includes(execution.state) && !stopSaving(execution);
}
