/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { trpc } from '@/trpc/client';
import { Button } from '@/components/ui/button';
import AdminErrorState from '@/components/admin/AdminErrorState';
import { getBillingRecordStatusPresentation } from '@/components/profile/billingRecordStatus';
import { AmountFactList, DocumentStatusBadge, PaymentDocumentLinks } from '@/components/payments/PaymentDocumentLinks';
import {
  ADMIN_REQUIRED_FACT_KINDS, buildAmountFactRows, formatMinorAmount, getPaymentChannelLabel, type AmountFact,
} from '@/lib/payment-display';
import {
  adminOrderUserLabel, adminOrdersPageCount, adminOrdersPageInput, adminOrdersUserParam, getBillingCycleLabel, getItemTypeLabel,
  getPaymentModeLabel, getPaymentStatusLabel,
} from './adminOrderView';
import { adminUserContact } from '@/lib/adminUserContact';
import { useDebouncedValue } from '@/app/(zh-hans)/admin/tickets/useDebouncedValue';

function formatDate(value: string | null | undefined) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).format(date);
}

/**
 * 后台支付订单：每笔订单写明是谁下的；能按邮箱、昵称、手机号或订单号搜；地址里带 `?user=账号编号` 时只看这个账号的
 * （用户详情里的"去支付订单"就是这样过来的）。
 */
export function AdminPaymentOrders() {
  const userId = adminOrdersUserParam(useSearchParams().get('user'));
  // A different account is a different list: it starts again at its first page with an empty search. Without the key the
  // page number of the list one came from would be kept, and an account with few orders would look as if it had none.
  return <AdminPaymentOrderList key={userId ?? 'all'} userId={userId} />;
}

function AdminPaymentOrderList({ userId }: { userId: string | null }) {
  const [page, setPage] = useState(0);
  const [typed, setTyped] = useState('');
  const search = useDebouncedValue(typed, 300);
  const input = adminOrdersPageInput(page, { userId, search });
  const { data, error, isLoading, isFetching, refetch } = trpc.payments.listAdminOrders.useQuery(input,
    { retry: false, placeholderData: previous => previous });

  if (error && !data) return <AdminErrorState error={error} onRetry={() => void refetch()} />;
  const total = data?.total ?? 0;
  const pageCount = adminOrdersPageCount(total, input.limit);
  const filtered = Boolean(userId || input.search);
  const onlyUser = userId ? data?.items.find(order => order.user?.id === userId)?.user ?? null : null;

  return (
    <div className="space-y-6 p-4 md:p-8">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-2xl font-bold md:text-3xl" style={{ color: 'var(--text-primary)' }}>支付订单</h1>
          <p className="mt-1" style={{ color: 'var(--text-tertiary)' }}>
            {filtered ? '符合条件的订单' : '所有用户的购买订单'}，按下单时间从新到旧 · 共 {total.toLocaleString()} 笔
          </p>
        </div>
        <input
          type="search"
          data-testid="admin-orders-search"
          aria-label="搜索订单"
          value={typed}
          onChange={(event) => { setTyped(event.target.value); setPage(0); }}
          placeholder="邮箱、昵称、手机号或订单号"
          className="h-9 w-full rounded-md border border-[var(--border-primary)] bg-[var(--bg-secondary)] px-3 text-sm text-[var(--text-primary)] sm:w-72"
        />
      </div>

      {userId && (
        <p data-testid="admin-orders-user-filter" className="flex flex-wrap items-center gap-3 rounded-lg p-3 text-sm"
          style={{ background: 'var(--bg-secondary)', border: '1px solid var(--border-primary)', color: 'var(--text-secondary)' }}>
          <span>只看一个账号的订单：{onlyUser ? adminOrderUserLabel(onlyUser, adminUserContact(onlyUser)) : `账号编号 ${userId}`}</span>
          <Link href="/admin/orders" className="text-[var(--color-primary)] hover:underline">看全部订单</Link>
        </p>
      )}

      {isLoading ? (
        <p className="py-8 text-center text-sm" style={{ color: 'var(--text-tertiary)' }}>正在加载订单…</p>
      ) : (data?.items.length ?? 0) === 0 ? (
        <p data-testid="admin-orders-empty" className="py-8 text-center text-sm" style={{ color: 'var(--text-tertiary)' }}>
          {filtered ? '没有符合条件的订单。换个关键词，或清空搜索看全部。' : '还没有订单'}
        </p>
      ) : (
        <div className="space-y-3" data-testid="admin-orders-list">
          {data?.items.map(order => {
            const status = getBillingRecordStatusPresentation(order.status);
            return (
              <div key={order.id} data-testid="admin-order-row" className="rounded-xl border p-4"
                style={{ background: 'var(--bg-secondary)', borderColor: 'var(--border-primary)' }}>
                <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                  <div className="min-w-0 space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-sm" style={{ color: 'var(--text-primary)' }}>
                      <span className="font-semibold">{getItemTypeLabel(order.itemType)}</span>
                      <span style={{ color: 'var(--text-tertiary)' }}>{getBillingCycleLabel(order.billingCycle)}</span>
                      <span className="rounded-full px-2.5 py-1 text-xs font-medium"
                        style={{ background: status.background, color: status.color }}>{status.label}</span>
                      <span className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
                        {getPaymentStatusLabel(order.paymentStatus)}
                      </span>
                      <DocumentStatusBadge status={order.documentStatus} />
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
                      <span>{formatMinorAmount(order.amountMinor, order.currency)}</span>
                      <span>{getPaymentChannelLabel(order.paymentChannelLabel)} · {getPaymentModeLabel(order.paymentMode)}</span>
                      <span>下单 {formatDate(order.createdAt)}</span>
                      <span>到账 {formatDate(order.fulfilledAt)}</span>
                      {order.invoiceNumber && <span>发票号 {order.invoiceNumber}</span>}
                    </div>
                    <AmountFactList testId="admin-order-amount-facts" rows={buildAmountFactRows(order.amountFacts as AmountFact[],
                      { required: ADMIN_REQUIRED_FACT_KINDS })} />
                    <p data-testid="admin-order-user" className="flex flex-wrap items-center gap-x-3 text-sm" style={{ color: 'var(--text-secondary)' }}>
                      <span>下单用户：{adminOrderUserLabel(order.user, order.user ? adminUserContact(order.user) : '—')}</span>
                      {order.user && order.user.id !== userId && (
                        <Link href={`/admin/orders?user=${order.user.id}`} className="text-xs text-[var(--color-primary)] hover:underline">
                          只看这个用户的订单
                        </Link>
                      )}
                    </p>
                    <p className="break-all font-mono text-xs" style={{ color: 'var(--text-disabled)' }}>订单 {order.id}</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <PaymentDocumentLinks record={order} />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="flex items-center justify-end gap-2 text-sm" style={{ color: 'var(--text-tertiary)' }}>
        <span>第 {page + 1} / {pageCount} 页</span>
        <Button size="sm" variant="outline" aria-label="上一页" disabled={page === 0 || isFetching}
          onClick={() => setPage(value => Math.max(0, value - 1))}>
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <Button size="sm" variant="outline" aria-label="下一页" disabled={page + 1 >= pageCount || isFetching}
          onClick={() => setPage(value => value + 1)}>
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>
      {error && data ? (
        <p role="alert" className="text-sm" style={{ color: 'var(--error)' }}>刷新订单失败，下面显示的是上一次读到的内容。</p>
      ) : null}
    </div>
  );
}
