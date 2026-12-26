/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const useQueryMock = vi.hoisted(() => vi.fn(() => ({ data: undefined, isError: false })));
const featuresMock = vi.hoisted(() => vi.fn(() => ({ data: undefined as undefined | { ownData: boolean; weeklyReview: boolean; publish?: boolean } })));
vi.mock('@/trpc/client', () => ({ trpc: { settings: { getPublicOffers: { useQuery: useQueryMock } },
  publishMonitor: { features: { useQuery: featuresMock } } } }));
import { faqItems } from '@/lib/landing-content';
import { PricingPlans } from './PricingPlans';
import { PricingFounderSeats, PricingOffersProvider } from './PricingFounder';
import { paywallQuote } from '@/components/paywall/paywallPlans';
import { PricingCreditPacks, PricingFaq, PricingStudio } from './PricingExtras';
import { pricingFaqItems, refundFaqItem } from './pricingContent';

const plan = (level: string, monthly: number, yearly: number, ready = true) => ({
  id: level + '-id', name: level, level, price: { monthly, yearly }, credits: { monthly: level === 'pro' ? 3480 : 8970, monthlyBonus: 0 },
  discount: level === 'pro' ? 0.05 : 0.1, checkoutReady: { monthly: ready, yearly: ready },
});
const PLANS = [plan('free', 0, 0), plan('pro', 29, 279), plan('gold', 69, 621)];
const LINKS = { signup: '/login?action=signup', membership: '/app/profile?tab=subscription' };
const text = (html: string) => html.replace(/<[^>]+>/g, ' ');

describe('pricing FAQ', () => {
  it('reuses the one shared refund answer from /faq instead of a second copy', () => {
    const shared = faqItems.find(item => item.question === '可以退款吗？');
    expect(refundFaqItem).toBe(shared);
    expect(pricingFaqItems).toContain(shared);
    const html = renderToStaticMarkup(createElement(PricingFaq));
    expect(html).toContain('可以退款吗？');
    expect(html).toContain('6% 手续费');
    expect(html).toContain('积分永不过期');
  });
});

describe('pricing plans', () => {
  it('shows server prices with monthly as the default and the yearly saving badge', () => {
    const html = renderToStaticMarkup(createElement(PricingPlans, { plans: PLANS, links: LINKS }));
    expect(html).toContain('data-testid="pricing-plan-free"');
    expect(html).toContain('$29');
    expect(html).toContain('$69');
    expect(html).toContain('每月自动续费 $29');
    expect(html).toContain('最高省 25%');
    const inputs = html.match(/<input[^>]*name="pricing-billing"[^>]*>/g) ?? [];
    expect(inputs.find(input => input.includes('checked'))).toContain('value="monthly"');
    expect(html).toContain('/app/profile?tab=subscription&amp;buy=pro&amp;cycle=monthly');
    expect(html).toContain('/app/profile?tab=subscription&amp;buy=gold&amp;cycle=monthly');
  });

  it('names publishing-and-data rows only while their switches are on; one-click publishing only on its own switch', () => {
    const render = () => text(renderToStaticMarkup(createElement(PricingPlans, { plans: PLANS, links: LINKS })));
    featuresMock.mockReturnValue({ data: undefined });
    expect(render()).not.toMatch(/作品数据|每周自动复盘|一键发布/);
    featuresMock.mockReturnValue({ data: { ownData: true, weeklyReview: false } });
    expect(render()).toContain('查看海外平台自有账号近 30 天作品数据');
    expect(render()).not.toMatch(/每周自动复盘|一键发布/);
    featuresMock.mockReturnValue({ data: { ownData: true, weeklyReview: true } });
    const html = renderToStaticMarkup(createElement(PricingPlans, { plans: PLANS, links: LINKS }));
    const row = html.match(/<tr[^>]*><td[^>]*>对标账号监控、90 天趋势、每周自动复盘<\/td>(.*?)<\/tr>/)?.[1] ?? '';
    expect(row.match(/aria-label="(有|没有)"/g)).toEqual(['aria-label="没有"', 'aria-label="有"']);
    expect(text(html)).not.toContain('一键发布');
    featuresMock.mockReturnValue({ data: { ownData: true, weeklyReview: true, publish: true } });
    expect(render()).toContain('一键发布到海外平台');
    featuresMock.mockReturnValue({ data: undefined });
  });

  // Owner 2026-11-12 (walkthrough items 10 and 30): the jury and the model comparison are on the pricing page, by each plan's switch.
  // Each row needs both: the tool's site-wide switch on (fusionReviewEnabled / fusionCompareEnabled, the same on every plan) and a plan
  // that carries it. A catalog that does not send the site-wide switch counts as off.
  it('names the jury and the model comparison only while the site-wide switch is on and a plan carries them, and marks which plan does', () => {
    const cells = (html: string, label: string) => html.match(new RegExp(`<tr[^>]*><td[^>]*>${label}</td>(.*?)</tr>`))?.[1]?.match(/aria-label="(有|没有)"/g);
    const render = (plans: unknown[]) => renderToStaticMarkup(createElement(PricingPlans, { plans: plans as never, links: LINKS }));
    const gold = (site: { review?: boolean; compare?: boolean }) => PLANS.map(item => ({ ...item,
      allowFusionReview: item.level === 'gold', allowFusionCompare: item.level === 'gold',
      ...(site.review === undefined ? {} : { fusionReviewEnabled: site.review }), ...(site.compare === undefined ? {} : { fusionCompareEnabled: site.compare }) }));
    expect(text(render(PLANS))).not.toMatch(/评审团|多模型对比/);
    const html = render(gold({ review: true, compare: true }));
    expect(cells(html, '多模型专家评审团（审阅运营策略报告）')).toEqual(['aria-label="没有"', 'aria-label="有"']);
    expect(cells(html, '多模型对比')).toEqual(['aria-label="没有"', 'aria-label="有"']);
    // Site-wide switch off: the row is gone although Gold carries the tool.
    const reviewOff = text(render(gold({ review: false, compare: true })));
    expect(reviewOff).not.toContain('评审团');
    expect(reviewOff).toContain('多模型对比');
    const compareOff = text(render(gold({ review: true, compare: false })));
    expect(compareOff).toContain('多模型专家评审团');
    expect(compareOff).not.toContain('多模型对比');
    // An older catalog answer without the site-wide switches: off.
    expect(text(render(gold({})))).not.toMatch(/评审团|多模型对比/);
    // Switch on, but no plan carries the tool: nothing to compare.
    const none = PLANS.map(item => ({ ...item, allowFusionReview: false, allowFusionCompare: false, fusionReviewEnabled: true, fusionCompareEnabled: true }));
    expect(text(render(none))).not.toMatch(/评审团|多模型对比/);
  });

  it('shows how many positioning profiles each plan allows, from the catalog, and nothing while the catalog does not say', () => {
    const before = renderToStaticMarkup(createElement(PricingPlans, { plans: PLANS, links: LINKS }));
    expect(text(before)).not.toContain('定位档案');
    const limits: Record<string, number> = { free: 1, pro: 3, gold: 6 };
    const withLimits = PLANS.map(item => ({ ...item, positioningProfileLimit: limits[item.level] }));
    const html = renderToStaticMarkup(createElement(PricingPlans, { plans: withLimits, links: LINKS }));
    const row = html.match(/<tr[^>]*><td[^>]*>定位档案数量<\/td>(.*?)<\/tr>/)?.[1] ?? '';
    expect(text(row).replace(/\s+/g, ' ').trim()).toBe('3 个 6 个');
    const free = html.match(/data-testid="pricing-plan-free".*?<\/section>/)?.[0] ?? '';
    expect(text(free)).toContain('1 个定位档案');
    // One plan without a usable number: no row, rather than a half-filled one.
    const partial = withLimits.map(item => (item.level === 'gold' ? { ...item, positioningProfileLimit: 0 } : item));
    expect(text(renderToStaticMarkup(createElement(PricingPlans, { plans: partial, links: LINKS })))).not.toContain('定位档案数量');
  });

  it('the free tier says sign-up credits are given, without a number', () => {
    const html = renderToStaticMarkup(createElement(PricingPlans, { plans: PLANS, links: LINKS }));
    const free = html.match(/data-testid="pricing-plan-free".*?<\/section>/)?.[0] ?? '';
    expect(text(free)).toContain('注册送积分，可以免费试用，开始做定位');
    expect(text(free)).not.toMatch(/\d+ ?积分/);
  });

  it('states the tax rule next to member prices without any tax amount', () => {
    const html = renderToStaticMarkup(createElement(PricingPlans, { plans: PLANS, links: LINKS }));
    expect(html).toContain('国际银行卡付款税另计，结账时按所在地计算；中国大陆银行卡订阅不另收税。');
    expect(html).not.toMatch(/税额|预计税/);
    const packs = renderToStaticMarkup(createElement(PricingCreditPacks, { plans: PLANS, failed: false,
      packages: [{ id: 'a', credits: 990, bonus_credits: 0, price: 9.9 }] }));
    expect(packs).toContain('积分包用国际银行卡付款，税另计，结账时按所在地计算。');
  });

  it('shows the Gold first month and, once yearly is picked, the founder price and seats left', () => {
    const offers = { goldFirstMonth: 49, founder: { price: 496, total: 50, available: 37 } };
    const html = renderToStaticMarkup(createElement(PricingPlans, { plans: PLANS, links: LINKS, offers }));
    expect(html).toContain('$49');
    expect(html).toContain('新用户首月');
    expect(html).toContain('之后每月 $69');
    const none = renderToStaticMarkup(createElement(PricingPlans, { plans: PLANS, links: LINKS, offers: { ...offers, goldFirstMonth: null } }));
    expect(none).not.toContain('首月');
    expect(paywallQuote(PLANS[2] as never, 'yearly', { founderUsd: 496 })).toMatchObject({ amount: 496, founder: true });
    const seats = renderToStaticMarkup(createElement(PricingOffersProvider, { offers, children: createElement(PricingFounderSeats, { founder: offers.founder }) }));
    expect(text(seats)).toContain('还剩 37 个名额');
    expect(text(html)).not.toContain('预计消耗');
  });

  it('shows no founder price when the server sends none or no seat is left', () => {
    for (const offers of [undefined, { founder: null }, { founder: { price: 496, total: 50, available: 0 } }]) {
      const html = renderToStaticMarkup(createElement(PricingPlans, { plans: PLANS, links: LINKS, offers }));
      expect(html).not.toContain('$496');
      expect(html).not.toContain('pricing-founder-seats');
    }
  });

  it('points to contact instead of a buy link when checkout is not ready', () => {
    const html = renderToStaticMarkup(createElement(PricingPlans, { plans: [plan('pro', 29, 279, false)], links: LINKS }));
    expect(html).toContain('href="/contact"');
    expect(html).not.toContain('/app/profile?tab=subscription');
  });

  it('says the catalog is unavailable instead of inventing prices', () => {
    expect(renderToStaticMarkup(createElement(PricingPlans, { plans: [], links: LINKS }))).toContain('会员方案暂时读不到');
  });
});

describe('credit packs and studio', () => {
  it('lists packs as members-only with the member discounts and no buy button', () => {
    const html = renderToStaticMarkup(createElement(PricingCreditPacks, { plans: PLANS, failed: false,
      packages: [{ id: 'a', name: 'S', credits: 990, bonus_credits: 0, price: 9.9 }, { id: 'b', credits: 0, bonus_credits: 0, price: 0 }] }));
    expect(html).toContain('只对付费会员开放');
    expect(html).toContain('Pro 9.5 折 · Gold 9 折');
    expect(html).toContain('990 积分');
    expect(html).toContain('$9.90');
    expect(html).not.toContain('<button');
    expect(html.match(/积分<\/b>/g)).toHaveLength(1);
  });

  it('keeps studio to a contact entry without promising team features', () => {
    const html = renderToStaticMarkup(createElement(PricingStudio));
    expect(html).toContain('href="/contact"');
    expect(html).not.toMatch(/共享工作空间|成员分权限|评审团/);
  });
});

it('follows the Owner copy rules across the whole page', () => {
  const page = text([
    renderToStaticMarkup(createElement(PricingPlans, { plans: PLANS, links: LINKS })),
    renderToStaticMarkup(createElement(PricingCreditPacks, { plans: PLANS, failed: false,
      packages: [{ id: 'a', credits: 990, bonus_credits: 0, price: 9.9 }] })),
    renderToStaticMarkup(createElement(PricingStudio)),
  ].join(' '));
  // No credit-cost estimate, no model names, no 7-day refund on the cards, no founder/first-month
  // offers, no unlaunched features, no upsell from packs to Gold.
  expect(page).not.toMatch(/预计|消耗|模型|7 天|退款|创始|首月|倒计时|评审团|即将上线|更划算/);
});

describe('second catalog', () => {
  const gold = { ...plan('gold', 599, 5990), level: 'gold' as const, pricingVersion: 2, avatarSeconds: 1800 };
  it('never combines old Gold offers with new terms', () => {
    expect(paywallQuote(gold, 'monthly', { goldFirstMonthUsd: 49 })?.amount).toBe(599);
    expect(paywallQuote(gold, 'yearly', { founderUsd: 496 })?.amount).toBe(5990);
    const html = renderToStaticMarkup(createElement(PricingPlans, { plans: [gold], links: LINKS }));
    expect(html).toContain('30 分钟，当月清零');
    expect(html).toContain('1,000 专供定位报告');
  });
  it('limits the new credit pack discount to Gold and names the eligible product', () => {
    const pro = { ...plan('pro', 199, 1990), pricingVersion: 2, avatarSeconds: 600, discount: 0 };
    const html = renderToStaticMarkup(createElement(PricingPlans, { plans: [pro, gold], links: LINKS }));
    expect(html).not.toContain('享会员折扣');
    expect(html).toContain('积分包按原价购买');
    expect(html).toContain('积分包享九折，数字人加量包按原价购买');
  });
  it('keeps pack validity separate', () => {
    const html = renderToStaticMarkup(createElement(PricingCreditPacks, { plans: [gold], failed: false,
      packages: [{ id: 'addon', price: 69, credits: 0, bonus_credits: 0, avatarSeconds: 600 }] }));
    expect(html).toContain('12 个月有效');
    expect(html).toContain('Turbo 10 分钟');
    expect(html).toContain('$69');
  });
});
