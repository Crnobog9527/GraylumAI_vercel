/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { renderToStaticMarkup } from 'react-dom/server';
import { it, expect, vi } from 'vitest';
import { CreditsAndSubscriptionCards } from './PersonalInfoCard';
vi.mock('@/trpc/client', () => ({ trpc: { credits: {
  getCreditsSummary: { useQuery: () => ({ data: { totalSpent: 0 } }) },
} } }));

it.each([1000, 0])('shows %i usable credits separately from the reserved amount', credits => {
  const html = renderToStaticMarkup(<CreditsAndSubscriptionCards user={{
    freeV2: true, subscription_tier: 'free', credits, reservedReportCredits: 1000,
  }} />);
  expect(html).toContain('可用积分');
  expect(html).toContain('报告专用 1,000');
  expect(html).toContain('>' + credits.toLocaleString() + '<');
  expect(html).toContain('订阅会员');
  expect(html).not.toContain('购买积分包');
});
it.each(['free','pro'] as const)('keeps the legacy %s card intact', subscription_tier => {
  const html = renderToStaticMarkup(<CreditsAndSubscriptionCards user={{ subscription_tier, credits: 500 }} />);
  expect(html).toContain('积分余额');
  expect(html).toContain('>500<');
  expect(html).toContain('购买积分包');
  expect(html).not.toContain('报告专用');
});
