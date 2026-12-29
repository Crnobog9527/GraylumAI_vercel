/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { CheckCircle2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatUsd } from '@/components/paywall/paywallPlans';
import { GOLD_FIRST_MONTH_USD, GOLD_FOUNDER_YEAR_USD } from '@/components/paywall/methodCheckout';
import type { MethodMembershipRow, PlanAction } from './methodPlanAction';

export interface PlanConfig {
  id: string;
  name: string;
  level: string;
  price: { monthly: number; yearly: number };
  features: string[];
  recommended?: boolean;
  highlight?: boolean;
}

// The recommended plan is told apart by a darker border (DESIGN.md: gold is only the current-plan tag; the recommendation tag is neutral).
const emphasis = { border: '1px solid var(--gl-border-strong, #dcdcdc)', outline: '1px solid var(--gl-border-strong, #dcdcdc)' };

function Amount({ value }: { value: string; highlight?: boolean }) {
  return <span className="text-3xl font-bold" style={{ color: 'var(--text-primary)' }}>{value}</span>;
}

/** One plan on the membership page; the button opens the card checkout dialog (or is hidden while it is closed). */
export function MembershipPlanCard({ plan, billingCycle, action, taxNote, firstMonth, founderSeats,
  legacyMember, founderRenewal = false, oneTime = false, onSelect }: {
  plan: PlanConfig;
  billingCycle: 'monthly' | 'yearly';
  /** null while card checkout is closed: no purchase entry is shown. */
  action: PlanAction | null;
  legacyMember?: MethodMembershipRow | null;
  taxNote: string | null;
  firstMonth: boolean;
  /** Real founder seats left for this card (Gold yearly only), 0 when none. */
  founderSeats: number;
  /** Server-projected one-time wallet founder renewal; its displayed amount is the existing $496 price. */
  founderRenewal?: boolean;
  oneTime?: boolean;
  onSelect: () => void;
}) {
  const highlight = Boolean(plan.recommended || plan.highlight);
  const price = Number(billingCycle === 'monthly' ? plan.price.monthly : plan.price.yearly);
  // The billing toggle only changes offers. The member's existing subscription keeps its own cycle.
  const wallet = action?.kind === 'wallet_renewal';
  const contract = legacyMember && action?.kind !== 'founder_renewal' ? {
    amount: wallet ? legacyMember.renewalPrice?.[billingCycle] : legacyMember.contractPriceUsd,
    cycle: wallet ? billingCycle : legacyMember.billing_cycle,
    label: wallet ? '原方案续买价' : legacyMember.auto_renew ? '你的续费价' : '原方案价（不自动续费）',
  } : null;
  return (
    <div data-testid={`profile-membership-plan-${plan.level}`} data-plan-id={plan.id} data-plan-level={plan.level}
      data-highlight-tone={highlight ? 'warm' : 'default'} className="relative rounded-xl p-5 transition-colors duration-200"
      style={{ background: 'var(--bg-primary)', border: highlight ? emphasis.border : '1px solid var(--border-primary)',
        outline: highlight ? emphasis.outline : 'none' }}>
      {plan.recommended && (
        <div data-testid={`profile-membership-plan-recommended-${plan.level}`}
          className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full px-3 py-1 text-xs font-medium"
          style={{ background: 'var(--gl-accent-tag, #f4efe3)', color: 'var(--gl-accent-tag-text, #7a5f2c)' }}>
          推荐
        </div>
      )}
      <h4 data-testid="profile-membership-plan-name" className="mb-4 text-center font-semibold" style={{ color: 'var(--text-primary)' }}>
        {plan.name}
      </h4>

      <div className="mb-4 grid justify-items-center gap-1 text-center">
        {contract ? (
          <>
            <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>{contract.label}</span>
            {contract.amount && contract.amount > 0 ? (
              <div className="flex items-baseline justify-center gap-1">
                <Amount value={formatUsd(contract.amount)} />
                <span className="text-sm" style={{ color: 'var(--text-tertiary)' }}>{contract.cycle === 'yearly' ? '/年' : '/月'}</span>
              </div>
            ) : <span>价格待核实</span>}
            <span className="text-xs" style={{ color: 'var(--text-tertiary)' }}>仅限原方案，新购按现价</span>
          </>
        ) : price === 0 ? (
          <span className="text-3xl font-bold" style={{ color: 'var(--text-primary)' }}>免费</span>
        ) : billingCycle === 'yearly' && (founderSeats > 0 || founderRenewal) ? (
          <>
            <div className="flex items-baseline justify-center gap-1">
              <Amount value={formatUsd(GOLD_FOUNDER_YEAR_USD)} highlight={highlight} />
              <span className="text-sm" style={{ color: 'var(--text-tertiary)' }}>/年</span>
            </div>
            <span data-testid={founderRenewal ? 'profile-founder-renewal-price' : 'profile-founder-seats'}
              className="text-sm" style={{ color: 'var(--text-secondary)' }}>
              {founderRenewal ? '创始会员续费价' : `创始会员 · 还剩 ${founderSeats} 个名额（共 50 个）`}
            </span>
            <span className="text-xs" style={{ color: 'var(--text-tertiary)' }}>标准年付 {formatUsd(price)}/年</span>
          </>
        ) : billingCycle === 'yearly' ? (
          <>
            <div className="flex items-center gap-2">
              <span className="text-sm line-through" style={{ color: 'var(--text-disabled)' }}>{formatUsd(plan.price.monthly)}/月</span>
              <span className="rounded px-1.5 py-0.5 text-xs" style={{ background: 'var(--success-bg)', color: 'var(--success)' }}>
                省{Math.round((1 - price / (plan.price.monthly * 12)) * 100)}%
              </span>
            </div>
            <div className="flex items-baseline justify-center gap-1">
              <Amount value={formatUsd(price)} highlight={highlight} />
              <span className="text-sm" style={{ color: 'var(--text-tertiary)' }}>/年</span>
            </div>
          </>
        ) : firstMonth ? (
          <>
            <div className="flex items-baseline justify-center gap-1">
              <span className="text-sm" style={{ color: 'var(--text-tertiary)' }}>首月</span>
              <Amount value={formatUsd(GOLD_FIRST_MONTH_USD)} highlight={highlight} />
            </div>
            <span className="text-sm" style={{ color: 'var(--text-tertiary)' }}>{oneTime ? '下次续买按标准价 ' : '之后每月 '}{formatUsd(price)}</span>
          </>
        ) : (
          <div className="flex items-baseline justify-center gap-1">
            <Amount value={formatUsd(price)} highlight={highlight} />
            <span className="text-sm" style={{ color: 'var(--text-tertiary)' }}>/月</span>
          </div>
        )}
        {price > 0 && oneTime ? (
          <span className="text-xs" style={{ color: 'var(--text-tertiary)' }}>一次性付款，不自动续费</span>
        ) : null}
        {price > 0 && taxNote ? (
          <span data-testid={`profile-membership-plan-tax-${plan.level}`} className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
            {taxNote}
          </span>
        ) : null}
      </div>

      <div className="mb-5 space-y-2">
        {plan.features?.map((feature, idx) => (
          <div key={idx} className="flex items-start gap-2 text-sm">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--success)' }} />
            <span style={{ color: 'var(--text-secondary)' }}>{feature}</span>
          </div>
        ))}
      </div>

      {action ? (
        <Button onClick={onSelect} className="h-auto min-h-10 w-full whitespace-normal px-3 py-2 text-center" disabled={action.disabled}
          style={{ background: action.disabled ? 'var(--bg-tertiary)' : 'var(--color-primary)',
          color: action.disabled ? 'var(--text-tertiary)' : 'var(--bg-primary)', cursor: action.disabled ? 'default' : 'pointer' }}>
          {action.label}
        </Button>
      ) : null}
    </div>
  );
}
