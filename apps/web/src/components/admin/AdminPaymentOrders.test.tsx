/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const calls: unknown[] = [];
const USER = '0e26a63b-7223-4ea4-aafc-2a3190c78761';
const order = {
  id: 'order-1', itemType: 'membership_plan', billingCycle: 'yearly', status: 'completed', paymentStatus: 'paid',
  amountMinor: 49600, currency: 'usd', createdAt: '2026-10-05T00:00:00Z', fulfilledAt: null,
  paymentChannel: 'stripe', paymentChannelLabel: 'Stripe', paymentMode: 'test', documentSource: 'stripe',
  documentStatus: 'unknown', amountFacts: [{ kind: 'paid', amount: '496.00', currency: 'usd', unit: 'major' }],
  invoiceNumber: null, invoicePdfUrl: null, hostedInvoiceUrl: null, receiptUrl: null,
  user: { id: USER, nickname: '阿甲', email: 'a@example.com', phone: null },
};
const address = vi.hoisted(() => ({ user: null as string | null }));
vi.mock('next/navigation', () => ({ useSearchParams: () => ({ get: (key: string) => (key === 'user' ? address.user : null) }) }));
vi.mock('@/trpc/client', () => ({ trpc: { payments: { listAdminOrders: {
  useQuery: (input: unknown) => {
    calls.push(input);
    return { data: { items: [order, { ...order, id: 'order-2', amountMinor: null, documentStatus: 'unavailable', user: null }], total: 45 },
      error: null, isLoading: false, isFetching: false, refetch: vi.fn() };
  },
} } } }));

import { AdminPaymentOrders } from './AdminPaymentOrders';

describe('AdminPaymentOrders', () => {
  it('requests a bounded page and shows only API fields with unknowns kept unknown', () => {
    const html = renderToStaticMarkup(createElement(AdminPaymentOrders));
    expect(calls[0]).toEqual({ offset: 0, limit: 20 });
    expect(html).toContain('共 45 笔');
    expect(html).toContain('第 1 / 3 页');
    expect(html).toContain('$496.00');
    expect(html).toContain('Stripe · 测试');
    expect(html).toContain('会员订阅');
    expect(html).toContain('年付');
    expect(html).toContain('<dt>渠道手续费</dt><dd style="color:var(--text-secondary)">未知</dd>');
    expect(html).toContain('<dt>到账净额</dt><dd style="color:var(--text-secondary)">未知</dd>');
    expect(html).toContain('data-status="unknown"');
    expect(html).toContain('data-status="unavailable"');
    // A null order amount is unknown, not $0.00.
    expect(html).not.toContain('$0.00');
  });

  it('names who placed each order, links to the orders of that account, and says so when the account cannot be read', () => {
    const html = renderToStaticMarkup(createElement(AdminPaymentOrders));
    expect(html).toContain('下单用户：阿甲（a@example.com）');
    expect(html).toContain(`href="/admin/orders?user=${USER}"`);
    expect(html).toContain('下单用户：账号已不存在或读不到');
    expect(html).toContain('placeholder="邮箱、昵称、手机号或订单号"');
    expect(html).not.toContain('只看一个账号的订单');
  });

  it('shows the orders of one account when the address names it, and ignores an address that is not an account number', () => {
    calls.length = 0;
    address.user = USER.toUpperCase();
    const html = renderToStaticMarkup(createElement(AdminPaymentOrders));
    expect(calls[0]).toEqual({ offset: 0, limit: 20, userId: USER });
    expect(html).toContain('只看一个账号的订单：阿甲（a@example.com）');
    expect(html).toContain('href="/admin/orders"');
    expect(html).not.toContain('只看这个用户的订单'); // already filtered to that account
    calls.length = 0;
    address.user = 'someone';
    renderToStaticMarkup(createElement(AdminPaymentOrders));
    expect(calls[0]).toEqual({ offset: 0, limit: 20 });
    address.user = null;
  });
});

it('starts a different account at its first page: the list is keyed by the account in the address', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('./AdminPaymentOrders.tsx', import.meta.url), 'utf8');
  // The page number is state of the keyed inner list, so following "只看这个用户的订单" from page 3 cannot keep offset 40.
  expect(source).toContain("<AdminPaymentOrderList key={userId ?? 'all'} userId={userId} />");
  expect(source.indexOf('const [page, setPage] = useState(0);')).toBeGreaterThan(source.indexOf('function AdminPaymentOrderList('));
});
