/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/trpc/client', () => {
  const mutation = () => ({ mutateAsync: vi.fn(), isPending: false });
  return { trpc: {
    useUtils: () => ({ admin: { previewPackageRefund: { fetch: vi.fn() }, getPackageRefundStatus: { fetch: vi.fn() } } }),
    admin: { decidePackageRefund: { useMutation: mutation }, executePackageRefund: { useMutation: mutation },
      reconcilePackageRefund: { useMutation: mutation }, rejectPackageRefund: { useMutation: mutation } },
  } };
});

const preview = vi.hoisted(() => ({ quote: null as Record<string, unknown> | null }));
vi.mock('./usePackageRefund', async importOriginal => {
  const actual = await importOriginal<typeof import('./usePackageRefund')>();
  return { usePackageRefund: () => ({ ...actual.usePackageRefund(), quote: preview.quote }) };
});

import { AdminPackageRefunds } from './AdminPackageRefunds';

describe('admin credit-pack refund section (PAY-STRIPE-MP 4b-1)', () => {
  it.each([
    ['wallet_membership', true, 'Waffo 银行卡订阅首期（退款成功后立即结束会员并停止续费）'],
    ['wallet_membership', false, '一次性会员（退款成功后会员立即结束）'],
    ['credit_package', false, '积分包'],
  ] as const)('labels the original purchase %s (subscription=%s)', (treatment, recurring, label) => {
    preview.quote = { treatment, currency: 'usd', ...(recurring ? { waffoSubscription: true } : {}) };
    try {
      const html = renderToStaticMarkup(createElement(AdminPackageRefunds));
      expect(html).toContain(`<dt>订单类型</dt><dd>${label}</dd>`);
    } finally { preview.quote = null; }
  });
  it('asks for the order, the billing ticket, the fee decision and its evidence before any quote', () => {
    const html = renderToStaticMarkup(createElement(AdminPackageRefunds));
    expect(html).toContain('积分包、一次性会员和 Waffo 订阅首期退款');
    for (const id of ['package-refund-orderId', 'package-refund-ticketId', 'package-refund-feePermitted', 'package-refund-feeEvidence']) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toContain('付款 7 天内、而且付款后整个账户没有用过任何积分才可退');
    expect(html).toContain('6% 手续费只按税前金额算');
    expect(html).toContain('Waffo 会员月付、年付和创始会员在这里处理，银行卡订阅仅限符合条件的首期，自动续费不退款');
    expect(html).toContain('退款始终沿原订单渠道执行');
    // Fee defaults to "not permitted" with the location-unknown basis (Owner 2026-10-22).
    expect(html).toContain('所在地不确定时选不扣；只有确认当地法律允许才选扣 6%');
    expect(html).toContain('value="location-unknown-no-fee"');
    expect(html).toContain('data-testid="package-refund-quote-button"');
    // Nothing to approve or execute before a server quote.
    expect(html).not.toContain('package-refund-approve-button');
    expect(html).not.toContain('package-refund-execute-button');
  });
});
