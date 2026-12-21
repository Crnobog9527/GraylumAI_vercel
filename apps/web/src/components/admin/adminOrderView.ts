/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */

export const ADMIN_ORDERS_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 50;

export function getItemTypeLabel(itemType: string | null | undefined) {
  if (itemType === 'credit_package') return '积分包';
  if (itemType === 'membership_plan') return '会员订阅';
  return '未知商品';
}

export function getBillingCycleLabel(cycle: string | null | undefined) {
  if (cycle === 'one_time') return '一次性';
  if (cycle === 'monthly') return '月付';
  if (cycle === 'yearly') return '年付';
  return '—';
}

export function getPaymentStatusLabel(status: string | null | undefined) {
  if (status === 'paid') return '已付款';
  if (status === 'unpaid') return '未付款';
  if (status === 'no_payment_required') return '无需付款';
  return status ? status : '未知';
}

export function getPaymentModeLabel(mode: string | null | undefined) {
  if (mode === 'test') return '测试';
  if (mode === 'live') return '正式';
  return '未知模式';
}

/**
 * Query input for one page; the server rejects limits above 50, so the client never asks for more. `userId` narrows to one
 * account (the link from the user detail); `search` is what was typed: an email, nickname, phone, or an order number.
 */
export function adminOrdersPageInput(page: number, filter: { userId?: string | null; search?: string } = {}, pageSize = ADMIN_ORDERS_PAGE_SIZE) {
  const limit = Math.min(Math.max(1, Math.floor(pageSize)), MAX_PAGE_SIZE);
  const safePage = Number.isFinite(page) && page > 0 ? Math.floor(page) : 0;
  const search = filter.search?.trim().slice(0, 64);
  return { offset: safePage * limit, limit, ...(filter.userId ? { userId: filter.userId } : {}), ...(search ? { search } : {}) };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The account in the address (`?user=`), only when it is an account number: anything else is ignored, never sent. */
export const adminOrdersUserParam = (value: string | null | undefined) => (value && UUID.test(value) ? value.toLowerCase() : null);

/** How the list names who placed an order. */
export function adminOrderUserLabel(user: { nickname: string | null } | null, contact: string) {
  if (!user) return '账号已不存在或读不到';
  return user.nickname ? `${user.nickname}（${contact}）` : contact;
}

export function adminOrdersPageCount(total: number, pageSize = ADMIN_ORDERS_PAGE_SIZE) {
  return total > 0 ? Math.ceil(total / pageSize) : 1;
}
