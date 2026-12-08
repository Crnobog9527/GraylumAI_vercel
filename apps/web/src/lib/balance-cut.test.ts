/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { getCreditsRechargeAction } from '@/components/credits/balancePresentation';
import {
  balanceCutNotice, BALANCE_CUT_NOTICE, continueMode, CONTINUE_AFTER_TOPUP, cutReplyTurn, TOP_UP_HREF, unsavedBalanceText, workItemCutNotice,
} from './balance-cut';

const reply = (turnId: number | null, balanceCut?: boolean) => ({ role: 'assistant' as const, turnId, ...(balanceCut ? { balanceCut } : {}) });
const asked = (turnId: number) => ({ role: 'user' as const, turnId });
const closed = (turnId: number, failureCode: string | null) => ({ turnId, failureCode });

describe('which reply was cut by the balance', () => {
  const cutView = { activeTurn: null, lastTurn: closed(7, 'turn_balance_cut'), messages: [asked(7), reply(7)] };
  it('is the last reply, read from the last closed turn or the message itself', () => {
    expect(cutReplyTurn(cutView)).toBe(7);
    expect(cutReplyTurn({ ...cutView, lastTurn: closed(9, 'turn_insufficient_credits'), messages: [asked(7), reply(7, true)] })).toBe(7);
  });
  it('is none for an ordinary reply, another failure, or no reply at all', () => {
    expect(cutReplyTurn(null)).toBeNull();
    expect(cutReplyTurn({ ...cutView, lastTurn: closed(7, null) })).toBeNull();
    expect(cutReplyTurn({ ...cutView, lastTurn: closed(7, 'turn_reply_cut') })).toBeNull();
    // a cut that saved nothing leaves the earlier, whole reply as the last one
    expect(cutReplyTurn({ ...cutView, lastTurn: closed(8, 'turn_balance_cut') })).toBeNull();
    expect(cutReplyTurn({ ...cutView, messages: [] })).toBeNull();
  });
  it('stays after a refused continuation, for as long as no later reply is saved', () => {
    const refused = { ...cutView, lastTurn: closed(8, 'turn_insufficient_credits') };
    expect(cutReplyTurn(refused, 7)).toBe(7);
    expect(cutReplyTurn({ ...refused, messages: [...cutView.messages, reply(9)] }, 7)).toBeNull();
  });
  it('moves to the continuation when that is cut too', () => {
    expect(cutReplyTurn({ activeTurn: null, lastTurn: closed(8, 'turn_balance_cut'), messages: [asked(7), reply(7), reply(8)] }, 7)).toBe(8);
  });
  it('offers nothing while a turn runs, except the minutes, which write no reply', () => {
    expect(cutReplyTurn({ ...cutView, activeTurn: { kind: 'chat' } })).toBeNull();
    expect(cutReplyTurn({ ...cutView, activeTurn: { kind: 'minutes' } })).toBe(7);
  });
});

describe('充值后继续', () => {
  it('continues with a balance, leads to top-up without one or at a balance the server already refused', () => {
    expect(continueMode(0, null)).toBe('top-up');
    expect(continueMode(30, null)).toBe('continue');
    expect(continueMode(3, 3)).toBe('top-up');
    expect(continueMode(503, 3)).toBe('continue');
    // an unread balance never blocks: the server decides
    expect(continueMode(null, 3)).toBe('continue');
  });
  it('says where the reply stopped, with one action: the continuation or the top-up page', () => {
    let pressed = 0;
    const press = balanceCutNotice({ turnId: 7, mode: 'continue', locked: false, onContinue: () => { pressed++; } });
    expect(press.text).toBe(BALANCE_CUT_NOTICE);
    expect(press.actions).toMatchObject([{ label: CONTINUE_AFTER_TOPUP, disabled: false }]);
    expect(press.actions![0]!.href).toBeUndefined();
    press.actions![0]!.onClick();
    const link = balanceCutNotice({ turnId: 7, mode: 'top-up', locked: false, onContinue: () => { pressed++; } });
    expect(link.actions).toMatchObject([{ label: CONTINUE_AFTER_TOPUP, href: TOP_UP_HREF }]);
    link.actions![0]!.onClick();
    expect(pressed).toBe(1);
    expect(TOP_UP_HREF).toBe(getCreditsRechargeAction('ready').href);
  });
  it('offers no continuation button in a topic window, where the user just sends a message after topping up', () => {
    const notice = workItemCutNotice(7);
    expect(notice.text).toContain(BALANCE_CUT_NOTICE);
    expect(notice.actions).toMatchObject([{ label: '去充值', href: TOP_UP_HREF }]);
  });
  it('has plain words for the billing codes, never an estimate of what a reply costs', () => {
    for (const code of ['TURN_INSUFFICIENT_CREDITS', 'TURN_BALANCE_CUT', 'TURN_CONTINUE_DENIED']) {
      expect(unsavedBalanceText(code)).toContain('没有扣费');
      expect(unsavedBalanceText(code)).not.toContain('预计');
    }
    expect(unsavedBalanceText('TURN_INSUFFICIENT_CREDITS')).toContain('余额不足，请充值后继续');
    expect(unsavedBalanceText('TURN_PROVIDER_BUSY')).toBeNull();
  });
});
