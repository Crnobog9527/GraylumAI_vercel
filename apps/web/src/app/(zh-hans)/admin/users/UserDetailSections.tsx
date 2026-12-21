/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { getBillingRecordStatusPresentation } from '@/components/profile/billingRecordStatus';
import { getBillingCycleLabel, getItemTypeLabel } from '@/components/admin/adminOrderView';
import { formatMinorAmount } from '@/lib/payment-display';
import { formatTicketNumber } from '@/lib/ticket-number';
import {
  actionTypeLabel, activityReason, formatMoment, subscriptionPeriodText, subscriptionStatusLabel, ticketStatusLabel,
  transactionTypeLabel,
} from './userDetailLabels';
import type { UsersAdmin } from './useUsersAdmin';

type Details = NonNullable<UsersAdmin['userDetails']>;

const cardStyle = { background: 'var(--bg-secondary)', border: '1px solid var(--border-primary)' };
const rowStyle = { background: 'var(--bg-tertiary)' };
const muted = { color: 'var(--text-tertiary)' };
const strong = { color: 'var(--text-primary)' };

function Section({ id, title, note, more, children }: {
  id: string; title: string; note?: string; more?: { href: string; label: string }; children: ReactNode;
}) {
  return (
    <Card data-testid={`admin-user-detail-${id}`} style={cardStyle}>
      <CardHeader className="flex flex-row items-baseline justify-between gap-3 space-y-0 pb-3">
        <CardTitle className="text-base" style={strong}>
          {title}{note && <span className="ml-2 text-xs font-normal" style={muted}>{note}</span>}
        </CardTitle>
        {more && <Link href={more.href} className="shrink-0 text-xs text-[var(--color-primary)] hover:underline">{more.label}</Link>}
      </CardHeader>
      <CardContent className="space-y-2">{children}</CardContent>
    </Card>
  );
}

const Empty = ({ children }: { children: ReactNode }) => <p className="py-3 text-sm" style={{ color: 'var(--text-disabled)' }}>{children}</p>;

export function UserSubscriptionSection({ details }: { details: Details }) {
  const { subscription } = details;
  return (
    <Section id="subscription" title="会员订阅">
      {subscription ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg p-3 text-sm" style={rowStyle}>
          <span className="font-medium" style={strong}>{subscription.planName ?? '未知方案'}</span>
          <span style={muted}>{getBillingCycleLabel(subscription.billingCycle)}</span>
          <Badge className="bg-slate-500/20 text-slate-300">{subscriptionStatusLabel(subscription.status)}</Badge>
          <span style={strong}>{subscriptionPeriodText(subscription)}</span>
        </div>
      ) : <Empty>没有订阅记录。会员等级如果不是免费版，是在后台手动设置的。</Empty>}
    </Section>
  );
}

export function UserOrdersSection({ details }: { details: Details }) {
  const { orders, ordersTotal } = details;
  return (
    <Section id="orders" title="订单" note={ordersTotal > orders.length ? `最近 ${orders.length} 笔，共 ${ordersTotal} 笔` : `共 ${ordersTotal} 笔`}
      more={{ href: `/admin/orders?user=${details.profile.id}`, label: '看这个用户的全部订单' }}>
      {orders.length === 0 ? <Empty>还没有下过单。</Empty> : orders.map(order => {
        const status = getBillingRecordStatusPresentation(order.status);
        return (
          <div key={order.id} className="rounded-lg p-3 text-sm" style={rowStyle}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-medium" style={strong}>{getItemTypeLabel(order.itemType)}</span>
              <span style={muted}>{getBillingCycleLabel(order.billingCycle)}</span>
              <span style={strong}>{formatMinorAmount(order.amountMinor, order.currency)}</span>
              <span className="rounded-full px-2 py-0.5 text-xs" style={{ background: status.background, color: status.color }}>{status.label}</span>
              <span className="ml-auto text-xs" style={muted}>{formatMoment(order.createdAt)}</span>
            </div>
            <p className="mt-1 break-all font-mono text-xs" style={{ color: 'var(--text-disabled)' }}>订单 {order.id}</p>
          </div>
        );
      })}
    </Section>
  );
}

export function UserTransactionsSection({ details }: { details: Details }) {
  const { transactions } = details;
  return (
    <Section id="transactions" title="积分流水" note={`最近 ${transactions.length} 条`} more={{ href: '/admin/transactions', label: '去交易记录' }}>
      {transactions.length === 0 ? <Empty>还没有积分变动。</Empty> : transactions.map(row => (
        <div key={row.id} className="flex items-start gap-3 rounded-lg p-3 text-sm" style={rowStyle}>
          <div className="min-w-0 flex-1">
            <p className="break-words" style={strong}>{row.description || transactionTypeLabel(row.type)}</p>
            <p className="mt-1 text-xs" style={muted}>{transactionTypeLabel(row.type)} · {formatMoment(row.created_at)}</p>
          </div>
          <div className="shrink-0 text-right">
            <p className={`font-semibold ${row.amount >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
              {row.amount >= 0 ? '+' : ''}{row.amount.toLocaleString()}
            </p>
            {typeof row.balance_after === 'number' && <p className="text-xs" style={muted}>余额 {row.balance_after.toLocaleString()}</p>}
          </div>
        </div>
      ))}
    </Section>
  );
}

export function UserTicketsSection({ details }: { details: Details }) {
  const { tickets } = details;
  const total = details.stats.totalTickets;
  return (
    <Section id="tickets" title="工单" note={total > tickets.length ? `最近 ${tickets.length} 个，共 ${total} 个` : `共 ${total} 个`}
      more={{ href: '/admin/tickets', label: '去工单管理' }}>
      {tickets.length === 0 ? <Empty>没有提过工单。</Empty> : tickets.map(ticket => (
        <div key={ticket.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg p-3 text-sm" style={rowStyle}>
          <span className="min-w-0 flex-1 truncate font-medium" style={strong}>{ticket.title}</span>
          <Badge className="bg-slate-500/20 text-slate-300">{ticketStatusLabel(ticket.status)}</Badge>
          <span className="font-mono text-xs" style={muted}>{formatTicketNumber(ticket.id, ticket.created_at)}</span>
        </div>
      ))}
    </Section>
  );
}

export function UserActivitySection({ details }: { details: Details }) {
  const logs = details.recentActivity;
  return (
    <Section id="activity" title="操作记录" note="后台对这个账号做过的修改，最近 10 条">
      {logs.length === 0 ? <Empty>后台还没有改过这个账号。</Empty> : logs.map(log => {
        const reason = activityReason(log.details);
        return (
          <div key={log.id} className="flex items-start gap-3 rounded-lg p-3 text-sm" style={rowStyle}>
            <div className="min-w-0 flex-1">
              <p className="break-words font-medium" style={strong}>{log.action}</p>
              {reason && <p className="mt-1 break-words text-xs" style={{ color: 'var(--text-secondary)' }}>原因：{reason}</p>}
              <p className="mt-1 text-xs" style={muted}>{formatMoment(log.created_at)}</p>
            </div>
            <Badge className="shrink-0 bg-slate-500/20 text-xs text-slate-400">{actionTypeLabel(log.action_type)}</Badge>
          </div>
        );
      })}
    </Section>
  );
}
