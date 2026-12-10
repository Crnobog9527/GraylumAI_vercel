/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { turnCodeNotice } from "@/app/(zh-hans)/app/runtime/turn-notices";
import { BALANCE_CUT, unsavedBalanceText } from "@/lib/balance-cut";
import { isTurnExecution } from "./mentor-turn-path";

/*
 * Owner 2026-12-07: a message whose turn failed (the model provider refused it) disappeared. The turn path saves the user's words
 * only together with the reply (turn_close), so a turn that closed without a reply leaves nothing of the message in the conversation;
 * the page used to keep a retained request for "重试", and the retry only read the closed turn back and dropped the request.
 * A message the user sent never disappears: once its turn has closed without a saved reply, the words go back into the message
 * box with one plain notice, and nothing is left for "重试" (the server already ended that turn).
 */

type History = { executions: readonly { executionId: string; requestIds?: readonly string[] }[]; activeExecution: string | null };

/**
 * What became of a sent turn, read back from the conversation: still `open` (running, or paused for credits), `saved` (its reply,
 * with the user's words, is in the conversation), or `lost` (closed without a reply). Only a turn-path turn whose id the server gave
 * is judged; a request never admitted, or an unread history, stays `open` and keeps its retained request.
 * A turn paused for credits and continued elsewhere (another tab or device) saves its reply under the continuation's turn, which names
 * this request as its root (review of #2095): that request is `saved`, never `lost`.
 */
export function sentTurnState(history: History | undefined, executionId: string | undefined, requestId?: string): "open" | "saved" | "lost" {
  if (!history || !executionId || !isTurnExecution(executionId) || history.activeExecution === executionId) return "open";
  return history.executions.some(execution => execution.executionId === executionId
    || Boolean(requestId && execution.requestIds?.includes(requestId))) ? "saved" : "lost";
}

/** The failure code of the conversation's last closed turn, when it is this turn (GET /api/turn `lastTurn`). */
export function lastTurnFailure(lastTurn: { turnId: number; failureCode: string | null } | null | undefined, executionId: string) {
  return lastTurn && `turn:${lastTurn.turnId}` === executionId && lastTurn.failureCode ? lastTurn.failureCode.toUpperCase() : null;
}

export const RESTORED_NOTE = "你发的内容已放回输入框，可以直接重新发送。";
const NOT_FINISHED = "这一轮没有完成，回复没有保存。";

/**
 * The one notice for a turn that ended without a reply. A known failure says what happened (TURN_PROVIDER_402: "模型服务暂时不可用，
 * 本轮已全额退回积分。"); an unknown one never says "请刷新后查看结果" (there is nothing to read back) nor shows its code.
 */
export function lostTurnNotice(code: string | null, restored = true): string {
  const known = code ? turnCodeNotice(code) : null;
  // BILL-ACTUAL: a turn the balance could not pay for says so, and that nothing was charged.
  const text = (code ? unsavedBalanceText(code) : null)
    ?? (known && !known.kept && !known.text.includes("（代码 ") ? known.text : NOT_FINISHED);
  return restored ? text + RESTORED_NOTE : text;
}

/** The words go back into the box; anything typed since stays, after them. The same text is never put back twice. */
export function restoreSentText(current: string, sent: string): string {
  if (!sent.trim() || current.includes(sent)) return current;
  return current.trim() ? sent + "\n\n" + current : sent;
}

type ReadBack = History & { lastTurn?: { turnId: number; failureCode: string | null } | null };

/**
 * After a sent turn was read back and its retained request released: the one notice for a turn that ended with a failure, or null.
 * Closed without a reply (`lost`): `restore` puts the words back and says whether it did (a host click has no words to put back,
 * checklist-nudge.ts refusedTurn); the notice says so only then. Closed with its reply saved but a failure code (TURN_REPLY_CUT): that code's notice.
 * `failureCode` is the code the stream ended with, if any; otherwise the conversation's `lastTurn` says it.
 */
export function endedTurnNotice(history: ReadBack | undefined, sent: { executionId?: string; requestId: string }, failureCode: string | null,
  restore: () => boolean): string | null {
  const { executionId } = sent, state = sentTurnState(history, executionId, sent.requestId);
  if (state === "open") return null;
  const code = failureCode ?? lastTurnFailure(history?.lastTurn, executionId!);
  // BILL-ACTUAL: a reply cut by the balance is said under the reply itself, with "充值后继续" (use-mentor-balance-cut.ts).
  if (state === "saved") return code && code !== BALANCE_CUT ? turnCodeNotice(code).text : null;
  return lostTurnNotice(code, restore());
}

/** A sent turn that ended without a reply; its message is the page's one notice for it (admission-message.ts). */
export class TurnEnded extends Error {
  constructor(notice: string) { super(notice); this.name = "TurnEnded"; }
}
