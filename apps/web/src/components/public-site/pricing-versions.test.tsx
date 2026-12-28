/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { renderToStaticMarkup as render } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { FaqPage } from './FaqPage';
import { ArticlePage } from './ArticlePage';
import { PricingPlans } from '@/components/pricing/PricingPlans';
import { FaqJ } from '@/components/landing/preview-j/SectionsJ';
import { buildLandingPageData } from '@/lib/landing/landing-page-data';
import { resolveLandingFlags } from '@/lib/landing/landing-flags';
import { compareHans, compareTw } from '@/lib/seo/content/compare';
import { withPricing } from '@/lib/seo/content/feature-pricing';
import { FEATURES, FEATURES_HUB } from '@/lib/seo/content/features';

vi.mock('@/trpc/client', () => ({ trpc: { settings: { getPublicOffers: { useQuery: () => ({}) } },
  publishMonitor: { features: { useQuery: () => ({}) } } } }));
const offers = { goldFirstMonth: 49, founder: { price: 496, total: 50, available: 17 } };

it.each([false, true])('keeps public content and structured data on one catalog (v2=%s)', v2 => {
  const plans = ['pro','gold'].map((level,i) => ({
    id: level, level, name: level, pricingVersion: v2 ? 2 : 1,
    price: { monthly: (v2 ? [199,599] : [29,69])[i], yearly: (v2 ? [1990,5990] : [279,621])[i] },
    credits: { monthly: (v2 ? [10000,30000] : [3480,8970])[i], monthlyBonus: 0 },
    discount: i ? 0.1 : v2 ? 0 : 0.05, checkoutReady: { monthly: true, yearly: true },
  }));
  const home = buildLandingPageData(resolveLandingFlags(), plans, offers);
  for (const html of [render(<FaqJ groups={home.faqGroups} />), JSON.stringify(home.faqItems), render(<FaqPage plans={plans} />)]) {
    expect(html).toContain(v2 ? '$199 一个月' : '$29 一个月');
    expect(html).toContain(v2 ? '10,000 积分' : '3,480 积分');
    expect(html).toContain(v2 ? 'Gold 会员买积分包 9 折' : 'Pro 会员 9.5 折');
    if (v2) expect(html).not.toMatch(/\$29 |3,480|创始会员|9\.5 折/);
  }
  expect(home.founderSeats).toBe(v2 ? null : 17);
  expect(home.offerList.map(o => o.price)).toEqual(v2 ? [0,199] : [0,29,49,69]);
  const pricing = render(<PricingPlans plans={plans} offers={offers} links={{ signup: '/', membership: '/' }} />);
  expect(pricing).toContain(v2 ? '2,000 积分，其中 1,000 专供定位报告' : '$49');
  if (v2) expect(pricing).not.toMatch(/\$49|创始会员|1,700/);
  for (const content of [compareHans(plans), compareTw(plans), withPricing(FEATURES_HUB,'hub',plans),
    ...FEATURES.map(f => withPricing(f.content,f.slug,plans))]) {
    const html = render(<ArticlePage content={content} />);
    expect(html).toMatch(v2 ? /送 2,000 點數，其中 1,000 專供定位報告|送 2,000 积分，其中 1,000 专供定位报告/ : /送 500 /);
    expect(html).not.toContain(v2 ? '送 500' : '送 2,000');
  }
});

it('omits price and signup amounts when the catalog is unavailable', () => {
  const home = buildLandingPageData(resolveLandingFlags(), [], offers);
  expect(home.faqGroups.flatMap(group => group.items).map(item => item.id)).not.toContain('faq-12');
  for (const html of [render(<FaqJ groups={home.faqGroups} />), JSON.stringify(home.faqItems), render(<FaqPage plans={[]} />)]) {
    expect(html).not.toMatch(/\$29 |3,480|\$199 |10,000/);
  }
  for (const content of [compareHans([]), compareTw([]), withPricing(FEATURES_HUB,'hub',[]),
    ...FEATURES.map(f => withPricing(f.content,f.slug,[]))]) {
    const html = render(<ArticlePage content={content} />);
    expect(html).toMatch(/免费开始|免費開始/);
    expect(html).not.toMatch(/注册送|註冊送|\$29 |\$199 /);
  }
});
