/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { getCreditsRechargeAction } from '@/components/credits/balancePresentation';
import {
  balanceCutNotice, BALANCE_CUT_NOTICE, continueMode, CONTINUE_AFTER_TOPUP, cutReplyTurn, TOP_UP_HREF, unsavedBalanceText,
} from './balance-cut';

const reply = (turnId: number, balanceCut = false) => ({ role: 'assistant' as const, turnId, balanceCut });
const asked = (turnId: number) => ({ role: 'user' as const, turnId, balanceCut: null });

describe('which reply was cut by the balance', () => {
  const cutView = { activeTurn: null, messages: [asked(7), reply(7, true)] };
  it('is the last saved reply, as the server marks it on the message', () => {
    expect(cutReplyTurn(cutView)).toBe(7);
  });
  it('is none for an ordinary reply, an unmarked one, or no reply at all', () => {
    expect(cutReplyTurn(null)).toBeNull();
    expect(cutReplyTurn({ ...cutView, messages: [] })).toBeNull();
    expect(cutReplyTurn({ ...cutView, messages: [asked(7), reply(7)] })).toBeNull();
    expect(cutReplyTurn({ ...cutView, messages: [{ role: 'assistant', turnId: 7 }] })).toBeNull();
  });
  it('stays after later turns that saved no reply, such as a refused continuation or an unanswered message', () => {
    expect(cutReplyTurn({ ...cutView, messages: [...cutView.messages, asked(9)] })).toBe(7);
  });
  it('is gone once a later reply is saved, and moves to a continuation that is cut too', () => {
    expect(cutReplyTurn({ ...cutView, messages: [...cutView.messages, reply(8)] })).toBeNull();
    expect(cutReplyTurn({ ...cutView, messages: [...cutView.messages, reply(8, true)] })).toBe(8);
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
  it('has plain words for the billing codes, never an estimate of what a reply costs', () => {
    for (const code of ['TURN_INSUFFICIENT_CREDITS', 'TURN_BALANCE_CUT', 'TURN_CONTINUE_DENIED']) {
      expect(unsavedBalanceText(code)).toContain('没有扣费');
      expect(unsavedBalanceText(code)).not.toContain('预计');
    }
    expect(unsavedBalanceText('TURN_INSUFFICIENT_CREDITS')).toContain('余额不足，请充值后继续');
    expect(unsavedBalanceText('TURN_PROVIDER_BUSY')).toBeNull();
  });
});
