/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Plain-language labels for what the user detail lists. Unknown values are shown as they are, never guessed.

const ACTION_TYPE_LABELS: Record<string, string> = {
  status_change: '账号状态', role_change: '角色', membership_change: '会员等级', credit_adjustment: '积分',
  signup_gift_settings: '设置', billing_overdraft_credits: '设置',
};
export const actionTypeLabel = (type: string) => ACTION_TYPE_LABELS[type] ?? type;

/** The reason typed when the change was made, when the log has one. */
export function activityReason(details: unknown): string | null {
  if (!details || typeof details !== 'object') return null;
  const reason = (details as Record<string, unknown>).reason;
  return typeof reason === 'string' && reason.trim() ? reason.trim() : null;
}

const SUBSCRIPTION_STATUS_LABELS: Record<string, string> = {
  active: '生效中', trialing: '试用中', past_due: '扣款失败，待补款', canceled: '已取消', cancelled: '已取消',
  incomplete: '未完成付款', incomplete_expired: '付款超时', unpaid: '未付款', paused: '已暂停',
};
export const subscriptionStatusLabel = (status: string | null) =>
  status ? SUBSCRIPTION_STATUS_LABELS[status] ?? status : '未知';

const TICKET_STATUS_LABELS: Record<string, string> = { open: '待处理', in_progress: '处理中', closed: '已关闭' };
export const ticketStatusLabel = (status: string) => TICKET_STATUS_LABELS[status] ?? status;

const TRANSACTION_TYPE_LABELS: Record<string, string> = {
  addition: '增加', deduction: '扣除', consumption: '消耗', checkin: '签到', purchase: '购买', refund: '退款',
};
export const transactionTypeLabel = (type: string) => TRANSACTION_TYPE_LABELS[type] ?? '其他';

export function formatDay(value: string | null | undefined) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('zh-CN');
}

export function formatMoment(value: string | null | undefined) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

/** What the subscription line says about the end of the paid period. */
export function subscriptionPeriodText(subscription: { status: string | null; cancelAtPeriodEnd: boolean; currentPeriodEnd: string | null }) {
  const day = formatDay(subscription.currentPeriodEnd);
  if (day === '—') return '到期日未知';
  if (subscription.status === 'canceled' || subscription.status === 'cancelled') return `已于 ${day} 结束`;
  return subscription.cancelAtPeriodEnd ? `${day} 到期，不再续费` : `${day} 续费`;
}
