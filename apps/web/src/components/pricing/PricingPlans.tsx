/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useState } from 'react';
import Link from 'next/link';
import { trpc } from '@/trpc/client';
import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';
import { PaywallCompareTable } from '@/components/paywall/PaywallPlanPicker';
import {
  PLAN_FIT, fusionRowShown, formatUsd, monthlyCredits, paywallQuote, pickPaywallPlans, profileLimitLabel, yearlyBadge,
  type PaywallBilling, type PaywallPlan, type PaywallPlanSource,
} from '@/components/paywall/paywallPlans';
import { PRICING_COPY as COPY } from './pricingContent';
import { PricingFounderSeats, PricingOffersProvider, useFounderPrice, type PricingOffers } from './PricingFounder';

const LABEL = { pro: 'Pro', gold: 'Gold' } as const;
const card = { background: 'var(--bg-secondary)', borderColor: 'var(--border-primary)' };

/** Sign-up and membership links, built by the server page so server and client HTML match. */
export type PricingLinks = { signup: string; membership: string };

/** Free / Pro / Gold with a monthly-yearly switch; monthly is the default (MASTER_PLAN §2.1 item 51). */
export function PricingPlans({ plans: source, links, offers }: {
  plans: readonly PaywallPlanSource[]; links: PricingLinks; offers?: PricingOffers;
}) {
  if (source.some(plan => plan.pricingVersion === 2)) offers = undefined;
  return <PricingOffersProvider offers={offers}><PricingPlansInner plans={source} links={links} offers={offers} /></PricingOffersProvider>;
}

/** On a phone (under 640px) a plan's button is 48px high with 16px words: the one thing on the card a thumb has to hit. */
const PHONE_CTA = 'max-sm:py-3 max-sm:text-base';

function PricingPlansInner({ plans: source, links, offers }: {
  plans: readonly PaywallPlanSource[]; links: PricingLinks; offers?: PricingOffers;
}) {
  const plans = pickPaywallPlans(source);
  const v2 = plans.some(p => p.pricingVersion === 2);
  const freePoints = v2 ? ['符合条件的新用户可领 2,000 积分，其中 1,000 专供定位报告',
    '每日名额有限，生成前确认扣分', '可读诊断、理由和一条选题样例，订阅后解锁打法与带练'] : COPY.freePoints;
  const features = trpc.publishMonitor.features.useQuery(undefined, { retry: false, staleTime: 300_000 }).data;
  const [billing, setBilling] = useState<PaywallBilling>('monthly');
  const founderUsd = useFounderPrice(offers?.founder);
  const badge = yearlyBadge(plans, v2 ? null : founderUsd);
  const yearly = plans.some(plan => paywallQuote(plan, 'yearly'));
  // The free tier's own number from the catalog ("1 个"), when the catalog sends it; the paid plans' are in the comparison table.
  const freeLimit = profileLimitLabel(source.find(plan => plan.level === 'free'));
  if (plans.length === 0) {
    return <p role="status" className="text-center text-sm" style={{ color: 'var(--text-tertiary)' }}>{COPY.catalogUnavailable}</p>;
  }
  return (
    <div className="grid gap-8">
      <div role="radiogroup" aria-label="计费周期" className="mx-auto grid w-full max-w-xs grid-cols-2 gap-1 rounded-full p-1"
        style={{ background: 'var(--bg-tertiary)' }}>
        {(['monthly', 'yearly'] as const).map(cycle => (
          <label key={cycle} className={cn('flex cursor-pointer items-center justify-center gap-1.5 rounded-full px-3 py-2 max-sm:min-h-11',
            'text-sm font-medium', cycle === 'yearly' && !yearly && 'cursor-not-allowed opacity-50')}
            style={billing === cycle ? { background: 'var(--bg-secondary)', color: 'var(--text-primary)' }
              : { color: 'var(--text-secondary)' }}>
            <input type="radio" name="pricing-billing" className="sr-only" value={cycle} checked={billing === cycle}
              disabled={cycle === 'yearly' && !yearly} onChange={() => setBilling(cycle)} />
            {cycle === 'monthly' ? '月付' : '年付'}
            {cycle === 'yearly' && badge ? <span className="rounded-full px-1.5 py-0.5 text-xs"
              style={{ background: 'var(--success-bg)', color: 'var(--success)' }}>{badge}</span> : null}
          </label>
        ))}
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <section data-testid="pricing-plan-free" data-card=""
          className="grid content-start gap-3 rounded-[var(--pub-radius-card,18px)] border p-5" style={card}>
          <h2 className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>{COPY.freeName}</h2>
          <p className="text-sm" style={{ color: 'var(--text-tertiary)' }}>{COPY.freeFit}</p>
          <p><b className="text-3xl" style={{ color: 'var(--text-primary)' }}>$0</b></p>
          <PointList points={freeLimit ? [freePoints[0], `${freeLimit}定位档案`, ...freePoints.slice(1)] : freePoints} />
          <Link className={cn('mt-2 rounded-full border px-4 py-2.5 text-center text-sm font-medium', PHONE_CTA)} style={{ borderColor: 'var(--border-primary)',
            color: 'var(--text-primary)' }} href={links.signup} data-a7s-event="cta_clicked" data-a7s-prop-location="pricing_free">{COPY.freeCta}</Link>
        </section>
        {plans.map(plan => <PaidPlanCard key={plan.id} plan={plan} billing={billing} membershipHref={links.membership} offers={offers}
          founderUsd={founderUsd}
          strategy={[...(plan.avatarSeconds ? [`数字人每月 ${plan.avatarSeconds / 60} 分钟，当月清零`] : []),
            ...(profileLimitLabel(plan) ? [profileLimitLabel(plan) + '定位档案'] : []),
            ...(fusionRowShown(plans, 'review') && plan.allowFusionReview ? [v2 ? '多模型专家评审团，每次 3,000 积分' : '多模型专家评审团'] : [])]}
          tools={[...(features?.ownData ? ['自有账号近 30 天作品数据'] : []),
            ...(features?.weeklyReview && plan.level === 'gold' ? ['90 天趋势、对标账号监控、每周自动复盘'] : []),
            ...(fusionRowShown(plans, 'compare') && plan.allowFusionCompare ? ['多模型对比'] : [])]} />)}
      </div>

      <div data-card="" className="rounded-[var(--pub-radius-card,18px)] border p-4" style={card}>
        <PaywallCompareTable plans={plans} />
      </div>
    </div>
  );
}

function PaidPlanCard({ plan, billing, membershipHref, offers, founderUsd, strategy, tools }: {
  strategy: string[]; tools: string[];
  plan: PaywallPlan; billing: PaywallBilling; membershipHref: string; offers?: PricingOffers; founderUsd: number | null;
}) {
  const quote = paywallQuote(plan, billing, { goldFirstMonthUsd: offers?.goldFirstMonth, founderUsd });
  const ready = quote?.checkoutReady === true;
  return (
    <section data-testid={`pricing-plan-${plan.level}`} data-card=""
      className={`grid content-start gap-3 rounded-[var(--pub-radius-card,18px)] border p-5 ${plan.level === 'gold' ? 'max-md:order-first' : ''}`}
      style={plan.level === 'gold' ? {
        background: 'radial-gradient(ellipse at top left,#493918,transparent 65%),#1b1a18', borderColor: '#493918', color: 'var(--text-primary)',
        '--text-primary': '#fff', '--text-secondary': '#f7f2e8', '--text-tertiary': '#ded5c6',
        '--success': '#f2c766', '--plan-cta-bg': '#fff', '--bg-primary': '#262626',
      } as React.CSSProperties : card}>
      <h2 className="flex items-center gap-2 text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
        {LABEL[plan.level]}
        {plan.level === 'gold' ? <span className="rounded-full px-2 py-0.5 text-xs font-medium"
          style={{ background: 'var(--warning-bg)', color: 'var(--warning)' }}>功能最全</span> : null}
      </h2>
      <p className="text-sm" style={{ color: 'var(--text-tertiary)' }}>{PLAN_FIT[plan.level]}</p>
      {quote ? (
        <div className="grid gap-0.5">
          <p className="flex flex-wrap items-baseline gap-x-2">
            <b className="text-3xl" style={{ color: 'var(--text-primary)' }}>{formatUsd(quote.amount)}</b>
            <span className="text-sm" style={{ color: 'var(--text-tertiary)' }}>{quote.perLabel === '首月' ? '新用户首月' : quote.perLabel}</span>
          </p>
          {quote.monthlyEquivalent ? <span className="text-sm" style={{ color: 'var(--text-tertiary)' }}>{quote.monthlyEquivalent}</span> : null}
          {quote.saving ? <span className="text-sm" style={{ color: 'var(--success)' }}>{quote.saving}</span> : null}
          {quote.founder ? <PricingFounderSeats founder={offers?.founder} /> : null}
        </div>
      ) : <p className="text-sm" style={{ color: 'var(--text-tertiary)' }}>暂不提供年付</p>}
      <h3 className="font-medium">策略与报告</h3>
      <PointList points={[`每月 ${monthlyCredits(plan).toLocaleString('en-US')} 积分`, '可以生成完整运营策略报告', ...strategy]} />
      <h3 className="font-medium">数据与工具</h3>
      <PointList points={[...tools, plan.pricingVersion !== 2 ? '可以购买积分包，享会员折扣'
        : plan.level === 'gold' ? '积分包享九折，数字人加量包按原价购买' : '积分包按原价购买']} />
      {quote ? <p data-testid={`pricing-renewal-${plan.level}`} className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
        {quote.founder ? founderRenewal(quote.amount) : quote.renewal}</p> : null}
      {quote ? <p data-testid={`pricing-tax-${plan.level}`} className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
        {COPY.planTaxNote}</p> : null}
      {ready ? (
        <Link className={cn('mt-1 rounded-full px-4 py-2.5 text-center text-sm font-semibold', PHONE_CTA)}
          style={{ background: 'var(--plan-cta-bg, var(--text-primary))', color: 'var(--bg-primary)' }}
          href={buyHref(membershipHref, plan.level, billing)}>{COPY.memberCta}</Link>
      ) : (
        <Link className={cn('mt-1 rounded-full border px-4 py-2.5 text-center text-sm font-medium', PHONE_CTA)}
          style={{ borderColor: 'var(--border-primary)', color: 'var(--text-primary)' }} href="/contact">{COPY.contactCta}</Link>
      )}
      {ready ? <small className="text-center text-xs" style={{ color: 'var(--text-tertiary)' }}>{COPY.memberCtaNote}</small> : null}
    </section>
  );
}

/** Opens this plan's checkout dialog on the membership page (SubscriptionCard ?buy=&cycle=), offers included. */
export function buyHref(membershipHref: string, level: string, billing: PaywallBilling) {
  return `${membershipHref}${membershipHref.includes('?') ? '&' : '?'}buy=${level}&cycle=${billing}`;
}

function PointList({ points }: { points: readonly string[] }) {
  return (
    <ul className="grid gap-1.5 text-sm" style={{ color: 'var(--text-secondary)' }}>
      {points.map(point => (
        <li key={point} className="flex items-start gap-2">
          <Check className="mt-0.5 h-4 w-4 flex-shrink-0" aria-hidden="true" style={{ color: 'var(--success)' }} />{point}
        </li>
      ))}
    </ul>
  );
}

/** The approved founder promise (MASTER_PLAN §2.1): same wording as the landing card. */
function founderRenewal(amount: number) {
  const price = formatUsd(amount);
  return `首年 ${price}；只要连续续费，一直按 Gold 价格的 6 折，目前每年 ${price}，可随时取消`;
}
