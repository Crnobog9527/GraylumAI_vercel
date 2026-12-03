/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { creditAdjustmentResult, describeUserChange, isSameAsCurrent, userChangeSubject } from './userChange';
import type { AdminUser } from './usersShared';

const user: AdminUser = {
  id: 'u1', email: 'a@example.com', nickname: '阿甲', avatar_url: null, role: 'user', status: 'active',
  membership_level: 'free', credits: 0, last_login_at: null, last_ip: null, created_at: '2026-01-02T00:00:00Z',
};

describe('confirmation wording for a change to one account', () => {
  it('names the account by nickname and contact, or by contact alone', () => {
    expect(userChangeSubject(user)).toBe('阿甲（a@example.com）');
    expect(userChangeSubject({ ...user, nickname: null })).toBe('a@example.com');
  });

  it('says from which value to which, and marks blocking an account and granting admin as dangerous', () => {
    const ban = describeUserChange({ kind: 'status', user, to: 'banned' });
    expect(ban).toMatchObject({ title: '封禁这个账号？', danger: true, confirmLabel: '确认封禁' });
    expect(ban.changes).toEqual([{ label: '账号状态', from: '正常', to: '封禁' }]);
    expect(ban.warning).toContain('立即生效');

    const restore = describeUserChange({ kind: 'status', user: { ...user, status: 'banned' }, to: 'active' });
    expect(restore).toMatchObject({ title: '恢复这个账号？', danger: false, warning: undefined });

    const gold = describeUserChange({ kind: 'membership', user, to: 'gold' });
    expect(gold.changes).toEqual([{ label: '会员等级', from: '免费版', to: 'Gold 黄金版' }]);
    expect(gold.warning).toContain('不会收款或退款');

    expect(describeUserChange({ kind: 'role', user, to: 'admin' })).toMatchObject({ title: '设为管理员？', danger: true });
    expect(describeUserChange({ kind: 'role', user: { ...user, role: 'admin' }, to: 'user' }))
      .toMatchObject({ title: '取消管理员？', danger: false, changes: [{ label: '角色', from: '管理员', to: '普通用户' }] });
  });

  it('does not treat picking the current value as a change', () => {
    expect(isSameAsCurrent({ kind: 'status', user, to: 'active' })).toBe(true);
    expect(isSameAsCurrent({ kind: 'membership', user, to: 'pro' })).toBe(false);
    expect(isSameAsCurrent({ kind: 'role', user, to: 'user' })).toBe(true);
  });
});

describe('what a credit adjustment reports', () => {
  it('states the amount the server applied, not the amount asked for', () => {
    expect(creditAdjustmentResult(200, { adjustment: 200, newCredits: 320 }))
      .toEqual({ tone: 'success', text: '已保存并生效：增加 200 积分，余额 320' });
    expect(creditAdjustmentResult(-100, { adjustment: -100, newCredits: 20 }))
      .toEqual({ tone: 'success', text: '已保存并生效：扣除 100 积分，余额 20' });
    // The balance was 20: only 20 could be taken.
    expect(creditAdjustmentResult(-100, { adjustment: -20, newCredits: 0 }))
      .toEqual({ tone: 'warning', text: '只扣除 20 积分，余额 0：余额不够，你要求扣除的是 100' });
    // Nothing to take: this is not reported as a deduction.
    const nothing = creditAdjustmentResult(-100, { adjustment: 0, newCredits: 0 });
    expect(nothing.tone).toBe('warning');
    expect(nothing.text).toContain('没有变动');
    expect(nothing.text).not.toContain('已保存');
  });
});
