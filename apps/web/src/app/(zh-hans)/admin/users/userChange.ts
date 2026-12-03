/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// A change to one account that is waiting for the Owner's confirmation, and how the confirmation words it.
import { adminUserContact } from '@/lib/adminUserContact';
import type { AdminConfirmChange } from '@/components/admin/AdminConfirmDialog';
import { membershipConfig, statusConfig, type AdminUser, type MembershipLevel, type UserRole, type UserStatus } from './usersShared';

export type PendingUserChange =
  | { kind: 'status'; user: AdminUser; to: UserStatus }
  | { kind: 'membership'; user: AdminUser; to: MembershipLevel }
  | { kind: 'role'; user: AdminUser; to: UserRole };

const roleLabels: Record<UserRole, string> = { user: '普通用户', admin: '管理员' };

export function userChangeSubject(user: AdminUser) {
  const contact = adminUserContact(user);
  return user.nickname ? `${user.nickname}（${contact}）` : contact;
}

export function describeUserChange(change: PendingUserChange): {
  title: string; changes: AdminConfirmChange[]; warning?: string; danger: boolean; confirmLabel: string; done: string;
} {
  const { user } = change;
  if (change.kind === 'status') {
    const from = statusConfig[user.status || 'active'].label;
    const to = statusConfig[change.to].label;
    const blocks = change.to !== 'active';
    return {
      title: blocks ? `${to}这个账号？` : '恢复这个账号？',
      changes: [{ label: '账号状态', from, to }],
      warning: blocks ? '保存后立即生效：这个用户不能再使用产品，直到你改回「正常」。' : undefined,
      danger: blocks,
      confirmLabel: blocks ? `确认${to}` : '确认恢复',
      done: `已保存并生效：账号状态改为「${to}」`,
    };
  }
  if (change.kind === 'membership') {
    const from = membershipConfig[user.membership_level || 'free'].label;
    const to = membershipConfig[change.to].label;
    return {
      title: '修改会员等级？',
      changes: [{ label: '会员等级', from, to }],
      warning: '这里只改等级，不会收款或退款，也不会增减积分。',
      danger: false,
      confirmLabel: '确认修改',
      done: `已保存并生效：会员等级改为「${to}」`,
    };
  }
  const to = roleLabels[change.to];
  const grants = change.to === 'admin';
  return {
    title: grants ? '设为管理员？' : '取消管理员？',
    changes: [{ label: '角色', from: roleLabels[user.role], to }],
    warning: grants ? '管理员能进入整个后台：查看所有用户、改积分和会员、改系统设置。' : undefined,
    danger: grants,
    confirmLabel: grants ? '确认设为管理员' : '确认取消',
    done: `已保存并生效：角色改为「${to}」`,
  };
}

/** The value the row shows now; choosing it again is not a change. */
export function isSameAsCurrent(change: PendingUserChange) {
  const { user } = change;
  if (change.kind === 'status') return (user.status || 'active') === change.to;
  if (change.kind === 'membership') return (user.membership_level || 'free') === change.to;
  return user.role === change.to;
}

/**
 * What a credit adjustment actually did. A deduction stops at a zero balance, so the server may apply less than was asked
 * for, or nothing: the message states the applied amount and never reports the requested one as done.
 */
export function creditAdjustmentResult(requested: number, result: { adjustment: number; newCredits: number }) {
  const applied = result.adjustment;
  const balance = `余额 ${result.newCredits.toLocaleString()}`;
  if (applied === 0) return { tone: 'warning' as const, text: `没有变动：余额已经是 0，没有可扣的积分（${balance}）` };
  const done = `${applied > 0 ? '增加' : '扣除'} ${Math.abs(applied).toLocaleString()} 积分，${balance}`;
  if (applied !== requested) {
    return { tone: 'warning' as const, text: `只${done}：余额不够，你要求扣除的是 ${Math.abs(requested).toLocaleString()}` };
  }
  return { tone: 'success' as const, text: `已保存并生效：${done}` };
}
