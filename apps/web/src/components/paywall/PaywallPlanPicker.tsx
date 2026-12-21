/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useState, type ReactNode } from 'react';
import { Check, Minus } from 'lucide-react';
import { cn } from '@/lib/utils';
import { trpc } from '@/trpc/client';
import {
  PLAN_EARLY_ACCESS, PLAN_FIT, PLAN_SUPPORT, formatUsd, fusionRowShown, monthlyCredits, packDiscountLabel, paywallQuote, profileLimitLabel,
  yearlyBadge,
  type PaywallBilling, type PaywallLevel, type PaywallPlan, type PaywallQuoteOptions,
} from './paywallPlans';

const LABEL: Record<PaywallLevel, string> = { pro: 'Pro', gold: 'Gold' };

type Props = {
  plans: PaywallPlan[];
  billing: PaywallBilling;
  selected: PaywallLevel;
  disabled: boolean;
  quoteOptions?: PaywallQuoteOptions;
  yearlyCheckoutAvailable: boolean;
  oneTime?: boolean;
  upgrade?: boolean;
  onBilling: (billing: PaywallBilling) => void;
  onSelect: (level: PaywallLevel) => void;
};

/** Billing switch and plan cards; monthly is the default (MASTER_PLAN §2.1 item 51). */
export function PaywallPlanPicker({ plans, billing, selected, disabled, quoteOptions, yearlyCheckoutAvailable,
  oneTime = false, upgrade, onBilling, onSelect }: Props) {
  const badge = yearlyBadge(plans, quoteOptions?.founderUsd ?? null);
  const yearly = yearlyCheckoutAvailable && plans.some(plan => paywallQuote(plan, 'yearly'));
  return (
    <fieldset className="grid min-w-0 gap-3" disabled={disabled}>
      <legend className="sr-only">计费周期和方案</legend>
      <div role="radiogroup" aria-label="计费周期" className="grid grid-cols-2 gap-1 rounded-lg p-1"
        style={{ background: 'var(--bg-tertiary)' }}>
        {(['monthly', 'yearly'] as const).map(cycle => (
          <label key={cycle} className={cn('flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-md px-3 py-2 sm:min-h-0',
            'text-sm font-medium', cycle === 'yearly' && !yearly && 'cursor-not-allowed opacity-50')}
            style={billing === cycle ? { background: 'var(--bg-secondary)', color: 'var(--text-primary)' }
              : { color: 'var(--text-secondary)' }}>
            <input type="radio" name="paywall-billing" className="sr-only" value={cycle} checked={billing === cycle}
              disabled={cycle === 'yearly' && !yearly} onChange={() => onBilling(cycle)} />
            {cycle === 'monthly' ? '月付' : '年付'}
            {cycle === 'yearly' && badge ? (
              <span className="rounded-full px-1.5 py-0.5 text-xs" style={{ background: 'var(--success-bg)', color: 'var(--success)' }}>
                {badge}
              </span>
            ) : null}
          </label>
        ))}
      </div>
      <div role="radiogroup" aria-label="会员方案" className={cn('grid gap-3', plans.length > 1 && 'sm:grid-cols-2')}>
        {plans.map(plan => {
          const quote = paywallQuote(plan, billing, quoteOptions);
          const active = selected === plan.level;
          return (
            <label key={plan.id} data-testid={`paywall-plan-${plan.level}`}
              className={cn('grid cursor-pointer gap-1.5 rounded-xl border p-3 text-sm', !quote && 'cursor-not-allowed opacity-60')}
              style={{ background: 'var(--bg-secondary)', borderColor: active ? 'var(--text-primary)' : 'var(--border-primary)',
                boxShadow: active ? '0 0 0 1px var(--text-primary)' : undefined }}>
              {!upgrade && <input type="radio" name="paywall-plan" className="sr-only" value={plan.level} checked={active}
                disabled={!quote} onChange={() => onSelect(plan.level)} />}
              <span className="flex items-center gap-2 text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
                {LABEL[plan.level]}
                {plan.level === 'gold' ? <span className="rounded-full px-2 py-0.5 text-xs font-medium"
                  style={{ background: 'var(--warning-bg)', color: 'var(--warning)' }}>
                  {quote?.founder ? '创始会员价' : quote?.perLabel === '首月' ? '新用户首月' : '功能最全'}</span> : null}
              </span>
              <span style={{ color: 'var(--text-tertiary)' }}>{PLAN_FIT[plan.level]}</span>
              {quote ? (
                <>
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <b className="text-2xl" style={{ color: 'var(--text-primary)' }}>{formatUsd(quote.amount)}</b>
                    <span style={{ color: 'var(--text-tertiary)' }}>{quote.perLabel}</span>
                    {quote.saving ? <em className="not-italic" style={{ color: 'var(--success)' }}>{quote.saving}</em> : null}
                  </span>
                  {quote.monthlyEquivalent ? <span style={{ color: 'var(--text-tertiary)' }}>
                    {oneTime && billing === 'monthly' ? quote.monthlyEquivalent.replace('之后每月', '下次续买按标准价')
                      : quote.monthlyEquivalent}</span> : null}
                </>
              ) : <span style={{ color: 'var(--text-tertiary)' }}>暂不提供年付</span>}
              <span style={{ color: 'var(--text-secondary)' }}>每月 {monthlyCredits(plan).toLocaleString('en-US')} 积分
                {profileLimitLabel(plan) && ` · ${profileLimitLabel(plan)}定位档案`}</span>
              {plan.level === 'gold' && plan.allowFusionReview && plan.allowFusionCompare &&
                fusionRowShown(plans, 'review') && fusionRowShown(plans, 'compare') &&
                <span>含多模型专家评审团和多模型对比</span>}
              {plan.level === 'pro' && !plan.allowFusionReview && fusionRowShown(plans, 'review') &&
                <span>不含多模型专家评审团</span>}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/**
 * Pro/Gold comparison; only rows the backend or an Owner decision backs (no unlaunched features). The publishing-and-
 * data rows (paywall v25 "发布与数据") follow the admin switches; one-click publishing has its own, off until it ships.
 * The jury and model-comparison rows follow the tool's site-wide switch and each plan's entitlement switch. The positioning-profile count is each plan's
 * own number from the catalog, and the row waits until the catalog sends it.
 */
export function PaywallCompareTable({ plans, highlight = 'jury', current }: {
  plans: PaywallPlan[]; highlight?: 'jury' | 'compare' | 'data'; current?: boolean;
}) {
  const features = trpc.publishMonitor.features.useQuery(undefined, { retry: false, staleTime: 300_000 }).data;
  // A phone (under 640px; Owner 2026-11-12, phone plan A): three columns do not fit, so the table shows one plan at a time and
  // a switch above it picks which. A computer shows every plan side by side and no switch. The rows and their words are the same.
  const [picked, setPicked] = useState<PaywallPlan['level'] | null>(null);
  if (plans.length < 2) return null;
  const shown = plans.find(plan => plan.level === picked)?.level ?? (current ? 'gold' : plans[0].level);
  const otherPlan = (plan: PaywallPlan) => plan.level !== shown && 'max-sm:hidden';
  const yes = <Check className="inline h-4 w-4" aria-label="有" style={{ color: 'var(--success)' }} />;
  const no = <Minus className="inline h-4 w-4" aria-label="没有" style={{ color: 'var(--text-disabled)' }} />;
  const rows: Array<[string, (plan: PaywallPlan) => ReactNode]> = [
    ['每月积分', plan => monthlyCredits(plan).toLocaleString('en-US')],
    // Shown once every plan in the table carries its limit (the public catalog returns it from #1903 on).
    ...(plans.every(plan => profileLimitLabel(plan)) ? [['定位档案数量',
      (plan: PaywallPlan) => profileLimitLabel(plan)] as [string, (plan: PaywallPlan) => ReactNode]] : []),
    ...(features?.publish ? [['一键发布到海外平台（TikTok、Instagram、YouTube 等）', () => yes] as [string, () => ReactNode]] : []),
    ...(features?.ownData ? [['查看海外平台自有账号近 30 天作品数据', () => yes] as [string, () => ReactNode]] : []),
    ...(features?.weeklyReview ? [['对标账号监控、90 天趋势、每周自动复盘',
      (plan: PaywallPlan) => (plan.level === 'gold' ? yes : no)] as [string, (plan: PaywallPlan) => ReactNode]] : []),
    // Owner 2026-11-12 (MASTER_PLAN §2.1, walkthrough item 10): the jury and the model comparison are named here too. Each row
    // shows while the tool's site-wide switch is on and a plan on sale carries it (fusionRowShown), and marks which plan does.
    ...(fusionRowShown(plans, 'review') ? [['多模型专家评审团（审阅运营策略报告）',
      (plan: PaywallPlan) => (plan.allowFusionReview ? yes : no)] as [string, (plan: PaywallPlan) => ReactNode]] : []),
    ...(fusionRowShown(plans, 'compare') ? [['多模型对比',
      (plan: PaywallPlan) => (plan.allowFusionCompare ? yes : no)] as [string, (plan: PaywallPlan) => ReactNode]] : []),
    ['积分包', plan => packDiscountLabel(plan.discount)],
    ['客服回复', plan => PLAN_SUPPORT[plan.level]],
    ['优先体验内测新功能', plan => (PLAN_EARLY_ACCESS[plan.level] ? yes : no)],
  ];
  const feature = { jury: '多模型专家评审团', compare: '多模型对比', data: '对标账号监控' }[highlight];
  const first = rows.findIndex(([label]) => label.startsWith(feature));
  if (first > 0) rows.unshift(...rows.splice(first, 1));
  return (
    <table className="w-full text-left text-sm" data-testid="paywall-compare" data-shown={shown}>
      <caption className="pb-3 sm:hidden">
        <div role="tablist" aria-label="选择要看的会员档" className="grid gap-1 rounded-lg p-1"
          style={{ gridTemplateColumns: `repeat(${plans.length}, minmax(0, 1fr))`, background: 'var(--bg-tertiary)' }}>
          {plans.map(plan => (
            <button key={plan.id} type="button" role="tab" aria-selected={plan.level === shown} onClick={() => setPicked(plan.level)}
              className="min-h-11 rounded-md text-sm font-medium"
              style={plan.level === shown ? { background: 'var(--bg-secondary)', color: 'var(--text-primary)' }
                : { color: 'var(--text-secondary)' }}>{LABEL[plan.level]}{current && plan.level === 'pro' && ' · 你现在'}</button>
          ))}
        </div>
      </caption>
      <thead>
        <tr style={{ color: 'var(--text-tertiary)' }}>
          <th className="py-1.5 font-medium">Pro 和 Gold 对比</th>
          {plans.map(plan => <th key={plan.id} className={cn('whitespace-nowrap py-1.5 font-medium max-sm:w-[42%] max-sm:pl-3 max-sm:text-right',
            otherPlan(plan))}>{LABEL[plan.level]}{current && plan.level === 'pro' && ' · 你现在'}</th>)}
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, cell]) => (
          <tr key={label} className="border-t" style={{
            background: label.startsWith(feature) ? '#fffaed' : undefined,
            borderColor: 'var(--border-primary)', color: 'var(--text-secondary)' }}>
            <td className="py-1.5 max-sm:py-2.5">{label}</td>
            {plans.map(plan => <td key={plan.id} className={cn('py-1.5 max-sm:py-2.5 max-sm:pl-3 max-sm:text-right',
              otherPlan(plan))}>{cell(plan)}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
