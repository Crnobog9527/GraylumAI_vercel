/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { ChatNotice } from '@/components/chat/ChatInlineNotice';

/*
 * BILL-ACTUAL (Owner 12-08, "只有一半的钱，那这个结果也只显示一半"): a reply the balance could not pay for in full is saved as far as
 * it was shown. Under it the page says it stopped there and offers to go on, with no time limit: the continuation is a new turn that
 * names the cut one (`continueOf`). There is no fixed start threshold, so only the server can say whether a small balance is enough.
 */
export const BALANCE_CUT = 'TURN_BALANCE_CUT';
export const BALANCE_CUT_NOTICE = '余额已用完，回答在这里中断';
export const CONTINUE_AFTER_TOPUP = '充值后继续';
/** The words a continuation request carries; the server never sends them to the model and saves no user message for them. */
export const CONTINUE_TEXT = '继续';
export const TOP_UP_HREF = '/app/profile?tab=subscription';

type CutView = {
  activeTurn: { kind: string } | null;
  messages: ReadonlyArray<{ role: 'user' | 'assistant'; turnId: number | null; balanceCut?: boolean | null }>;
};

/**
 * The turn whose reply stopped where the balance ran out and has no saved reply after it, or null. Read only from the mark the server
 * keeps on the message (`balanceCut`), so a refused continuation, a reload or another device leaves the offer where it was; once a
 * later reply is saved it is gone (the server refuses it). Nothing is offered while a turn other than the minutes runs.
 */
export function cutReplyTurn(view: CutView | null): number | null {
  if (!view || (view.activeTurn && view.activeTurn.kind !== 'minutes')) return null;
  const last = view.messages.findLast(message => message.role === 'assistant');
  return last?.balanceCut === true ? last.turnId : null;
}

/**
 * What the button does. `credits` null: the balance is not read, so the server decides. `shortAt`: the balance at which the server
 * already refused to go on; until it is higher the button leads to top-up.
 */
export function continueMode(credits: number | null, shortAt: number | null): 'continue' | 'top-up' {
  if (credits === null) return 'continue';
  return credits <= 0 || (shortAt !== null && credits <= shortAt) ? 'top-up' : 'continue';
}

export function balanceCutNotice(input: {
  turnId: number; mode: 'continue' | 'top-up'; locked: boolean; onContinue: () => void;
}): ChatNotice {
  return {
    id: 'balance-cut-' + input.turnId, tone: 'warning', text: BALANCE_CUT_NOTICE,
    actions: [input.mode === 'top-up'
      ? { label: CONTINUE_AFTER_TOPUP, href: TOP_UP_HREF, onClick: () => {} }
      : { label: CONTINUE_AFTER_TOPUP, disabled: input.locked, onClick: input.onContinue }],
  };
}

/** The words for a billing code of a turn that saved no reply (a continuation included), or null for any other code. */
export function unsavedBalanceText(code: string): string | null {
  if (code === 'TURN_INSUFFICIENT_CREDITS') return '余额不足，请充值后继续。这次没有扣费。';
  if (code === BALANCE_CUT) return '余额不足，请充值后继续。这一轮没有生成内容，没有扣费。';
  if (code === 'TURN_CONTINUE_DENIED') return '这段回答现在不能接着写了：对话里已经有了新的内容。直接发一条消息就可以继续聊，这次没有扣费。';
  return null;
}
