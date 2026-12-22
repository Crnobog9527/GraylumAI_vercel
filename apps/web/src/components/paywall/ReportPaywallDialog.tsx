/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { PaywallStory } from './PaywallStory';
import layout from './paywall.module.css';
import { DATA_COPY } from './DataStory';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PaywallCompareTable, PaywallPlanPicker } from './PaywallPlanPicker';
import { MethodCheckoutForm } from './MethodCheckoutForm';
import { CHECKOUT_COPY } from './methodCheckout';
import { SUPPORT_TICKET_HREF, UNPAID_SUBSCRIPTION_BLOCKS_PURCHASE } from '@/components/profile/subscriptionPlanButtonState';
import { formatUsd, fusionPlanLevel, paywallQuote, type PaywallBilling, type PaywallLevel } from './paywallPlans';
import { usePaywallCheckout } from './usePaywallCheckout';
import { reportPaywallView } from '@/lib/analytics/events';
import { trpc } from '@/trpc/client';
import { profileTabHref } from '@/lib/profile-tabs';
import { REPORT_PAYWALL_COPY as REPORT_COPY } from './reportPaywallCopy';
import { goldSceneCopy, upgradeTarget, type GoldScene } from './goldScenePaywallCopy';
import { coachSceneCopy } from './coachScenePaywallCopy';
import { PageSkeleton } from '@/components/ui/page-skeleton';
import { cn } from '@/lib/utils';
import { lightDialogStyle, lightOverlayClass, lightPortalClass } from '@/components/design/light-portal';
import sheet from '@/components/design/bottom-sheet.module.css';

/**
 * Scene 1 of the paywall design v25: a free user who confirmed every step asks for the report.
 * Left: what the report gives (nothing already confirmed is lost). Right: plans from the server
 * and the card checkout (`payments.methodCheckout`). No credit-cost estimate, no model names, no consent switch the
 * backend lacks (design README "文案规则").
 */
export type PaywallScene = 'report' | 'coach' | 'data' | GoldScene;

export function ReportPaywallDialog({ onClose, scene = 'report', minLevel = 'pro' }: { onClose: () => void; scene?: PaywallScene; minLevel?: 'pro' | 'gold' }) {
  // One paywall_view per display (GA4 only, consent-gated; the funnel continues with begin_checkout / purchase).
  const reported = useRef(false);
  useEffect(() => {
    if (reported.current) return;
    reported.current = true;
    reportPaywallView(scene);
  }, [scene]);
  // A Gold-only scene is also opened by Pro members, whose purchase is an upgrade with the old subscription named; that flow
  // lives on the subscription page. Only a free account buys inline here.
  const entitlements = trpc.user.getEntitlements.useQuery(undefined, { enabled: scene !== 'report', staleTime: 30_000, retry: false });
  const memberLevel = scene === 'report' ? 'free' : entitlements.isError ? 'unknown' : entitlements.data ? (entitlements.data.level ?? 'free') : 'loading';
  const checkout = usePaywallCheckout();
  const [body, setBody] = useState<HTMLElement | null>(null);
  useEffect(() => { setBody(document.body); }, []);
  if (!body) return null;
  const view = <ReportPaywallView checkout={checkout} onClose={onClose} scene={scene} memberLevel={memberLevel} minLevel={minLevel} />;
  return createPortal(scene === 'jury' ? <JuryPaywall checkout={checkout} onClose={onClose} memberLevel={memberLevel}/> : view, body);
}

function JuryPaywall(props: { checkout: PaywallCheckout; memberLevel: string; onClose: () => void }) {
  const available = trpc.fusionReview.available.useQuery(undefined, { staleTime: 60_000, retry: false });
  return <ReportPaywallView {...props} scene="jury" debate={!available.isError && available.data?.debate === true}/>;
}

export type PaywallCheckout = ReturnType<typeof usePaywallCheckout>;

/** The paywall itself, given the plans and purchase action; kept apart so it renders without a server. */
export function ReportPaywallView({ checkout: fullCheckout, debate = false, onClose, scene = 'report', memberLevel = 'free', minLevel = 'pro' }: {
  checkout: PaywallCheckout; debate?: boolean; onClose: () => void; scene?: PaywallScene; memberLevel?: string; minLevel?: 'pro' | 'gold';
}) {
  const [billing, setBilling] = useState<PaywallBilling>('monthly');
  // A Gold-only feature offers only the Gold plans (Gold first month and the founder price still come from the server).
  // The coach scene sells Pro and Gold both (a member-only Skill for the two plans), so it is not Gold-only.
  // (A Skill that needs Gold sells only the Gold plans, like the Gold-only scenes, so nobody buys Pro for it.)
  const goldOnly = scene !== 'report' && scene !== 'data' && (scene !== 'coach' || minLevel === 'gold');
  const inlinePurchase = memberLevel === 'free';
  // The jury and the model comparison name and sell the plans whose own entitlement switch carries the tool (not a fixed "Gold");
  // while the catalog names no such plan, the words name none and the Gold plans are offered as before.
  const tool = scene === 'compare' || scene === 'jury' ? scene : null;
  const need = tool ? fusionPlanLevel(fullCheckout.plans, tool) : null;
  const carries = tool === 'jury' ? 'allowFusionReview' : 'allowFusionCompare';
  const checkout = goldOnly ? { ...fullCheckout, plans: fullCheckout.plans.filter(item => (tool && need ? item[carries] === true : item.level === 'gold')) }
    : fullCheckout;
  const COPY = scene === 'data' ? { ...REPORT_COPY, ...DATA_COPY }
    : scene === 'coach' ? { ...REPORT_COPY, ...coachSceneCopy(minLevel) } : tool ? { ...REPORT_COPY, ...goldSceneCopy(tool, need) } : REPORT_COPY;
  const target = tool ? upgradeTarget(need) : ' Gold';
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  const pro = memberLevel === 'pro';
  const end = pro && checkout.method.entry?.memberships.find(row => row.purchase_membership_level === 'pro' && !row.inGrace)?.entitlement_end;
  const [selected, setSelected] = useState<PaywallLevel>(goldOnly ? 'gold' : 'pro');
  const dialog = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = overlay.current!;
    const opener = document.activeElement;
    node.showModal();
    dialog.current?.focus({ preventScroll: true });
    return () => {
      node.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  // A press that starts and ends on the dimmed area around the panel closes it, as the close button does (on a phone the strip
  // above the sheet). A drag that starts inside the panel and ends outside does not; nor does a press inside a dialog opened on top.
  const pressedBackdrop = useRef(false);
  // While the catalog is out, the tool's plan is not known yet: show a placeholder instead of the "更高级别会员" words, which are
  // only for a catalog that could not be read or names no such plan.
  const planPending = checkout.loading || memberLevel === 'loading';
  const failed = checkout.catalogFailed || !checkout.plans.length;
  const upgrade = goldOnly && pro && (!tool || need === 'gold');
  const seats = checkout.method.entry?.founder;

  const plan = checkout.plans.find(item => item.level === selected) ?? checkout.plans[0];
  const quote = plan ? paywallQuote(plan, billing, checkout.quoteOptions) : null;
  const purchase = plan && quote ? checkout.purchaseFor(plan, billing) : null;
  const lowest = checkout.plans.length ? Math.min(...checkout.plans.map(item => item.price.monthly)) : null;

  function chooseBilling(next: PaywallBilling) {
    setBilling(next);
    // Keep a plan that has a price for the chosen cycle selected.
    if (plan && !paywallQuote(plan, next, checkout.quoteOptions)) {
      const other = checkout.plans.find(item => paywallQuote(item, next, checkout.quoteOptions));
      if (other) setSelected(other.level);
    }
  }

  return (
    <dialog ref={overlay} role="presentation" onCancel={event => { event.preventDefault(); onClose(); }}
      className={cn(layout.overlay, lightOverlayClass, sheet.host)}
      data-testid="report-paywall-backdrop"
      onPointerDown={event => { pressedBackdrop.current = event.target === event.currentTarget; }}
      onClick={event => { if (pressedBackdrop.current && event.target === event.currentTarget) onClose(); pressedBackdrop.current = false; }}>
      <div ref={dialog} role="dialog" aria-modal="true" tabIndex={-1}
        aria-labelledby={planPending ? undefined : 'report-paywall-title'} aria-label={planPending ? (tool === 'jury' ? '评审团' : '多模型对比') : undefined}
        data-testid="report-paywall"
        className={cn(layout.panel, lightPortalClass, sheet.panel)}
        style={lightDialogStyle}>
        <Button variant="ghost" size="icon" aria-label="关闭" className={layout.close}
          onClick={onClose}>
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>


        {planPending ? <div className="col-span-full p-6"><PageSkeleton compact rows={4} label="会员方案读取中"/>
          <Button disabled className="mt-6 w-full">正在读取价格…</Button>
        </div> : <>
          <div className={layout.contents}>
            <PaywallStory scene={scene} copy={COPY} debate={debate}/>
            <section className={cn(layout.buy, upgrade && layout.upgrade)}>
              <header>
                <h2 id="report-paywall-title">{COPY.title}</h2>
                <p>{COPY.lede}</p>
              </header>
              <div className={layout.options}>
              {failed ? <p role="alert" className="text-sm text-red-800">{COPY.catalogFailed}</p> : <>
                {pro && <p className={layout.note}>你现在是 <b>Pro 会员</b>
                  {end && Number.isFinite(Date.parse(end)) && `，用到 ${new Date(end).toLocaleDateString('zh-CN', { dateStyle: 'long' })}`}。</p>}
                {checkout.founderSeats > 0 && seats && plan?.level === 'gold' && billing === 'yearly' && quote?.founder &&
                  <p data-testid="paywall-founder-seats" className={layout.note}>
                    <b>Gold 创始会员 · 年付 {formatUsd(quote.amount)}</b> 还剩 {checkout.founderSeats} 个名额（共 {seats.total} 个）
                  </p>}
                <div className={layout.anchor}>
                  <div>{COPY.anchorConsultant}<b>{COPY.anchorConsultantPrice}</b></div>
                  {lowest && <div>{goldOnly ? `Graylum${target} 会员` : COPY.anchorGraylum}
                    <b>{formatUsd(lowest)} / 月{!goldOnly && '起'}</b></div>}
                  <small>来源：<a className="underline" href={COPY.anchorSourceUrl} target="_blank" rel="noopener noreferrer">HawkSEM</a>
                    （2026-07-27）</small>
                </div>
                {(inlinePurchase || upgrade) && <PaywallPlanPicker plans={checkout.plans} billing={billing} selected={plan?.level ?? selected}
                  upgrade={upgrade} quoteOptions={checkout.quoteOptions}
                  yearlyCheckoutAvailable={checkout.method.methodsFor('membership_plan', 'yearly').length > 0}
                  disabled={checkout.method.pending} oneTime={checkout.method.entry?.purchaseChannel === 'waffo' && !checkout.method.entry.waffoPrimary}
                  onBilling={chooseBilling} onSelect={setSelected} />}
                <PaywallCompareTable plans={fullCheckout.plans} highlight={scene === 'data' ? 'data' : tool ?? 'jury'} current={pro}/>
                {upgrade && <p className={layout.note}><b>升级后：</b>Gold 立即生效，原来的 Pro 到本期结束后停止续费，不退差价。剩下的积分都保留。</p>}
                {inlinePurchase && plan && quote &&
              <MethodCheckoutForm footer={footer} checkout={checkout.method} purchase={purchase} billingCycle={billing} testIdPrefix="report-paywall"
                price={`${formatUsd(quote.amount)} ${quote.perLabel}`} renewal={quote.renewal}
                cta={`${COPY.cta} · ${formatUsd(quote.amount)} ${quote.perLabel}`} ctaSub={COPY.ctaSub}
                blockedReason={checkout.unpaidSubscription ? UNPAID_SUBSCRIPTION_BLOCKS_PURCHASE : purchase ? null : COPY.notReady}
                onGoldFirstDeclined={checkout.declineFirstMonth}
                onFounderDeclined={checkout.declineFounder} onFounderSoldOut={checkout.markFounderSoldOut}
                fineprint={quote.founder ? CHECKOUT_COPY.founderRule : null}
                notice={checkout.founderSoldOut && plan.level === 'gold' && billing === 'yearly' ? CHECKOUT_COPY.founderSoldOut : null} />
                }
                {checkout.unpaidSubscription && <>
                  {!inlinePurchase && <p role="status">{UNPAID_SUBSCRIPTION_BLOCKS_PURCHASE}</p>}
                  <a data-testid="report-paywall-support-ticket" href={SUPPORT_TICKET_HREF} className="inline-flex min-h-11 items-center underline">提交工单</a>
                </>}
              </>}
              </div>
            </section>
          </div>
          <footer className={layout.till}>
            <div ref={setFooter} className="grid gap-1"/>
            {failed ? <Button className="h-11 w-full" onClick={() => void checkout.retryCatalog()}>重新读取</Button>
              : !inlinePurchase && !checkout.unpaidSubscription &&
                <div data-testid="paywall-upgrade-via-subscription">
                  <Button asChild className="h-auto min-h-11 w-full flex-col py-2">
                    <a href={profileTabHref('subscription') + (upgrade && quote ? `&buy=gold&cycle=${billing}` : '')}
                      target="_blank" rel="noopener">
                      {upgrade && quote ? `升级 Gold · ${formatUsd(quote.amount)} ${quote.perLabel}` : `去订阅页升级到${target}`}
                      <small>下一步：选付款方式，确认后才扣款</small>
                    </a>
                  </Button>
                </div>}
            <Button variant="ghost" className="h-11 sm:h-9" onClick={onClose}>{COPY.later}</Button>
          </footer>
        </>}
      </div>
    </dialog>
  );
}
