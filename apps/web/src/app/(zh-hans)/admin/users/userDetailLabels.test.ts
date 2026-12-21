/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import {
  actionTypeLabel, activityReason, subscriptionPeriodText, subscriptionStatusLabel, ticketStatusLabel, transactionTypeLabel,
} from './userDetailLabels';

describe('user detail labels', () => {
  it('uses plain words for known values and leaves unknown ones as they are', () => {
    expect(actionTypeLabel('credit_adjustment')).toBe('积分');
    expect(actionTypeLabel('something_new')).toBe('something_new');
    expect(subscriptionStatusLabel('past_due')).toBe('扣款失败，待补款');
    expect(subscriptionStatusLabel(null)).toBe('未知');
    expect(ticketStatusLabel('in_progress')).toBe('处理中');
    expect(transactionTypeLabel('consumption')).toBe('消耗');
    expect(transactionTypeLabel('x')).toBe('其他');
  });

  it('shows the typed reason of a change only when there is one', () => {
    expect(activityReason({ reason: ' 违规 ' })).toBe('违规');
    expect(activityReason({ reason: '' })).toBeNull();
    expect(activityReason({ reason: 3 })).toBeNull();
    expect(activityReason(null)).toBeNull();
  });

  it('says whether the subscription renews, ends or has ended', () => {
    const end = '2026-12-31T12:00:00Z';
    const day = new Date(end).toLocaleDateString('zh-CN');
    expect(subscriptionPeriodText({ status: 'active', cancelAtPeriodEnd: false, currentPeriodEnd: end })).toBe(`${day} 续费`);
    expect(subscriptionPeriodText({ status: 'active', cancelAtPeriodEnd: true, currentPeriodEnd: end })).toBe(`${day} 到期，不再续费`);
    expect(subscriptionPeriodText({ status: 'canceled', cancelAtPeriodEnd: false, currentPeriodEnd: end })).toBe(`已于 ${day} 结束`);
    expect(subscriptionPeriodText({ status: 'active', cancelAtPeriodEnd: false, currentPeriodEnd: null })).toBe('到期日未知');
  });
});
