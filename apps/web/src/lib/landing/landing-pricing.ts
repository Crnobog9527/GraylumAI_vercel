/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {
  formatUsd, pickPaywallPlans, type PaywallBilling, type PaywallPlan, type PaywallPlanSource,
} from '@/components/paywall/paywallPlans';
import type { LandingFeature } from './landing-flags';

/**
 * Price cards for the landing page in the paywall v25 card format (offer final 2026-10-13, section 4b):
 * big current price, struck-out original, tag, saving, renewal text under the button, who it fits.
 * Every number comes from the server: plans from the catalog, the Gold first month and the founder offer from
 * settings.getPublicOffers (landing-offers.ts). When one is not passed in, that part is not shown (never a hard-coded
 * $49 or $496).
 */
export type LandingOffers = {
  goldFirstMonth?: number | null;
  founder?: { price: number; total: number; available: number } | null;
};

export type CardQuote = {
  price: string;
  per: string;
  strike: string | null;
  tag: string | null;
  saving: string | null;
  renewal: string;
};

export type LandingCardKey = 'pro' | 'gold' | 'founder';

export type LandingCard = {
  key: LandingCardKey;
  name: string;
  recommended: boolean;
  result: { text: string; needs: readonly LandingFeature[] };
  fit: string;
  cta: string;
  checkoutReady: Record<PaywallBilling, boolean>;
  quotes: Record<PaywallBilling, CardQuote | null>;
  // Shown instead of a price on a billing tab the card does not offer.
  missingNote: Partial<Record<PaywallBilling, string>>;
};

export type LandingPricing = {
  cards: LandingCard[];
  yearlyBadge: string | null;
  // The badge once the founder card is gone (the page drops it when the live seat count reaches 0).
  yearlyBadgeWithoutFounder: string | null;
  founderOpen: boolean;
  proMonthly: number | null;
  /** The Gold first month while the server offers it (LANDING_PROMO_OFFERS) and it is below the monthly price; else null. */
  goldFirstMonth: { first: number; monthly: number } | null;
};

const CARD_TEXT = {
  pro: {
    name: 'Pro',
    result: { text: '专心做好 1 个账号，报告和每周发什么都替你排好', needs: ['report', 'content'] },
    fit: '刚起步、先专心做好 1 个账号',
    cta: '开通 Pro',
  },
  gold: {
    name: 'Gold',
    result: { text: '多个账号一起做，每周 AI 教练替你看数据、调方向', needs: ['publish', 'coach'] },
    fit: '布局多个平台、多个账号，要多角度的专业方案',
    cta: '开通 Gold',
  },
  founder: {
    name: '创始会员',
    result: { text: 'Gold 的全部，加上直接和创始人沟通', needs: ['founder'] },
    fit: '想长期做、想直接和创始人交流',
    cta: '成为创始会员',
  },
} as const;

const usable = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

/** Monthly equivalent rounded down to the cent so it never understates the price per month. */
function perMonth(yearly: number) {
  return formatUsd(Math.floor((yearly / 12) * 100) / 100);
}

function savingPercent(monthly: number, yearly: number) {
  const percent = Math.floor(((monthly * 12 - yearly) / (monthly * 12)) * 100);
  return percent > 0 ? percent : 0;
}

function yearlyQuote(monthly: number, yearly: number, tag: string | null, renewal: string): CardQuote {
  const saved = monthly * 12 - yearly;
  return {
    price: formatUsd(yearly), per: '/年', strike: saved > 0 ? formatUsd(monthly * 12) : null, tag,
    saving: saved > 0 ? `比按月付省 ${formatUsd(saved)} · 相当于 ${perMonth(yearly)}/月` : `相当于 ${perMonth(yearly)}/月`,
    renewal,
  };
}

function standardYearly(plan: PaywallPlan) {
  if (!usable(plan.price.yearly)) return null;
  return yearlyQuote(plan.price.monthly, plan.price.yearly, null,
    `每年自动续费 ${formatUsd(plan.price.yearly)}，可随时取消`);
}

function goldMonthly(plan: PaywallPlan, firstMonth: number | null): CardQuote {
  const monthly = formatUsd(plan.price.monthly);
  if (firstMonth !== null && firstMonth < plan.price.monthly) {
    const first = formatUsd(firstMonth);
    return { price: first, per: ' 首月', strike: monthly, tag: '新用户首月', saving: `首月 ${first}，之后每月 ${monthly}`,
      renewal: `首月 ${first}，之后每月 ${monthly} 自动续费，可随时取消` };
  }
  return { price: monthly, per: '/月', strike: null, tag: null, saving: null, renewal: `每月自动续费 ${monthly}，可随时取消` };
}

function planCard(key: 'pro' | 'gold', plan: PaywallPlan, monthly: CardQuote): LandingCard {
  const text = CARD_TEXT[key];
  return {
    key, name: text.name, recommended: key === 'gold', result: text.result, fit: text.fit, cta: text.cta,
    checkoutReady: { monthly: plan.checkoutReady?.monthly === true, yearly: plan.checkoutReady?.yearly === true },
    quotes: { monthly, yearly: standardYearly(plan) }, missingNote: {},
  };
}

/** Builds the three cards from the server catalog and, when the server provides them, the special offers. */
export function buildLandingPricing(source: readonly PaywallPlanSource[] | undefined, offers: LandingOffers = {}): LandingPricing {
  if (source?.some(plan => plan.pricingVersion === 2)) offers = {};
  const plans = pickPaywallPlans(source);
  const pro = plans.find(plan => plan.level === 'pro');
  const gold = plans.find(plan => plan.level === 'gold');
  const cards: LandingCard[] = [];
  const savings: number[] = [];

  if (pro) {
    const price = formatUsd(pro.price.monthly);
    cards.push(planCard('pro', pro, { price, per: '/月', strike: null, tag: null, saving: null,
      renewal: `每月自动续费 ${price}，可随时取消` }));
    if (usable(pro.price.yearly)) savings.push(savingPercent(pro.price.monthly, pro.price.yearly));
  }
  let goldFirstMonth: LandingPricing['goldFirstMonth'] = null;
  if (gold) {
    const firstMonth = usable(offers.goldFirstMonth) ? offers.goldFirstMonth : null;
    if (firstMonth !== null && firstMonth < gold.price.monthly) goldFirstMonth = { first: firstMonth, monthly: gold.price.monthly };
    cards.push(planCard('gold', gold, goldMonthly(gold, firstMonth)));
    if (usable(gold.price.yearly)) savings.push(savingPercent(gold.price.monthly, gold.price.yearly));
  }

  const founder = offers.founder;
  const founderOpen = Boolean(gold && founder && usable(founder.price) && founder.available > 0);
  if (gold && founder && founderOpen) {
    const text = CARD_TEXT.founder;
    const yearly = yearlyQuote(gold.price.monthly, founder.price, '创始会员 · 6 折',
      `首年 ${formatUsd(founder.price)}；只要连续续费，一直按 Gold 价格的 6 折，目前每年 ${formatUsd(founder.price)}，可随时取消`);
    cards.push({
      key: 'founder', name: text.name, recommended: false, result: text.result, fit: text.fit, cta: text.cta,
      checkoutReady: { monthly: false, yearly: true },
      quotes: { monthly: null, yearly }, missingNote: { monthly: '（创始会员只有年付）' },
    });
  }

  const badge = (percent: number) => (percent > 0 ? `最高省 ${percent}%` : null);
  const withoutFounder = Math.max(0, ...savings);
  const best = founderOpen && gold && founder ? Math.max(withoutFounder, savingPercent(gold.price.monthly, founder.price)) : withoutFounder;
  return {
    cards,
    yearlyBadge: badge(best),
    yearlyBadgeWithoutFounder: badge(withoutFounder),
    founderOpen,
    proMonthly: pro ? pro.price.monthly : null,
    goldFirstMonth,
  };
}

/**
 * The home page's Gold first-month line under "Graylum AI：$29/月起" (Owner 2026-11-06 "A：显示"): the pricing page's wording
 * (its "新用户首月" label, the first-month amount and "之后每月 $69", paywallQuote), with the server's numbers.
 */
export function goldFirstMonthLine(offer: NonNullable<LandingPricing['goldFirstMonth']>): string {
  return `Gold 新用户首月 ${formatUsd(offer.first)}，之后每月 ${formatUsd(offer.monthly)}`;
}

/**
 * Prices for the home page's SoftwareApplication JSON-LD: only what its price area shows. Structured data must match the
 * visible page (Google's structured data policy), and the home page's price area is the comparison plus
 * "Graylum AI：$29/月起" (Owner 2026-10-15, MASTER_PLAN section 2.1: no plan cards there), so the list is free and the Pro
 * monthly price that line is built from (`proMonthly`, the same number PriceJ renders). With LANDING_PROMO_OFFERS on, the
 * Gold first-month line shows under it (Owner 2026-11-06), so its two prices are listed from the same `goldFirstMonth` the
 * line is written from. Yearly prices and the founder offer are on the pricing page only.
 */
export function landingOfferList(pricing: Pick<LandingPricing, 'proMonthly' | 'goldFirstMonth'>) {
  const offers = [{ name: '免费', price: 0 }];
  if (pricing.proMonthly === null) return offers;
  offers.push({ name: 'Pro 月付', price: pricing.proMonthly });
  if (pricing.goldFirstMonth) {
    offers.push({ name: 'Gold 新用户首月', price: pricing.goldFirstMonth.first }, { name: 'Gold 月付', price: pricing.goldFirstMonth.monthly });
  }
  return offers;
}
