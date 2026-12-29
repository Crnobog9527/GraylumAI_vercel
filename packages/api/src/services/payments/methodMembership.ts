/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { GOLD_FIRST_MONTH_CENTS, FOUNDER_PRICE_CENTS } from './publicOffers';
import type { SupabaseClient } from '@supabase/supabase-js';
import { readPaymentMethodRoutes, newPurchaseChannel } from './methodRouting';
import { methodCheckoutMethods, methodCheckoutReady } from './methodCheckoutGate';
import { refreshStripeTestClockUser } from './stripeTestClock';
import { readFounderStatus } from '../founder/member';

type PaidMembership = { snapshotCredits?: number | null; snapshotBonus?: number | null;
  snapshotPrice?: string | null; recurringPrice?: string | null;
  pricingVersion?: number | null; id: string; subscription_id: string; purchase_membership_level: string; payment_method: string;
  payment_channel: string; auto_renew: boolean | null; entitlement_start: string; entitlement_end: string; offer_kind: string;
  billing_cycle: string; provider_payment_method?: string | null };
type SubscriptionState = { id: string; status: string; cancel_at_period_end: string | boolean | null;
  method_cancel_requested_at: string | null; method_cancel_confirmed_at: string | null;
  current_period_end?: string; credit_release_terminated_at?: string | null };
const GRACE_MS = 24 * 3600 * 1000;

// Match the credit grant (0211): monthly bonus only, annual remainder in the first periods.
function contractCredits(cycle: string, credits?: number | null, bonus?: number | null) {
  if (credits == null || !Number.isSafeInteger(credits) || credits < 0) return null;
  if (cycle === 'yearly') return { monthly: Math.floor(credits / 12), extraMonths: credits % 12 };
  if (cycle !== 'monthly' || bonus == null || !Number.isSafeInteger(bonus) || bonus < 0) return null;
  return { monthly: credits + bonus, extraMonths: 0 };
}

/** Read-only member-page projection. Orders remain the authority for paid access; a pending
 * checkout or provider subscription status alone cannot grant membership. Founder capacity is
 * shared across merchants/methods in the same mode, matching 0204's atomic reservation. */
export async function readMethodMembership(db: SupabaseClient, userId: string, now = Date.now(),
  env: Record<string, string | undefined> = process.env, mode: 'test' | 'live' = 'test') {
  const clockTimes = mode === 'test' ? await refreshStripeTestClockUser(db, userId, env) : new Map<string, number>();
  const asOf = (row: PaidMembership) => clockTimes.get(row.id) ?? now;
  // R7 (0296): the Stripe account's mode (live in production); founder seats are counted per mode like admission.
  const [routes, orders, founderOrders, refundedOrders] = await Promise.all([
    readPaymentMethodRoutes(db),
    db.from('payment_orders').select([
      'id', 'subscription_id', 'purchase_membership_level', 'payment_method', 'payment_channel', 'auto_renew',
      'entitlement_start', 'entitlement_end', 'offer_kind', 'billing_cycle', 'provider_payment_method',
      'pricingVersion:purchase_snapshot->pricingVersion', 'snapshotPrice:purchase_snapshot->>price',
      'snapshotCredits:purchase_snapshot->credits', 'snapshotBonus:purchase_snapshot->bonus_credits',
      'recurringPrice:checkout_request->providerRequest->priceSnapshot->>amount',
    ].join(',')).eq('user_id', userId).eq('payment_mode', mode)
      .eq('item_type', 'membership_plan').eq('qualification_state', 'sold')
      .eq('payment_status', 'paid').eq('status', 'completed').not('fulfilled_at', 'is', null)
      // Also the last 24 hours: a still-renewing card subscription keeps access in its renewal grace (0214/0238).
      .gt('entitlement_end', new Date(now - GRACE_MS).toISOString()).order('entitlement_start', { ascending: true }).limit(100),
    // One statement/snapshot: separately reading sold and reserved can double-count a
    // reservation that becomes sold between reads, or temporarily understate occupied slots.
    db.from('payment_orders').select('qualification_state')
      .eq('payment_mode', mode).eq('offer_kind', 'founder')
      .or('qualification_state.in.(sold,reserved),and(qualification_state.eq.review,qualification_closed_ref.is.null)')
      .limit(51),
    db.from('payment_orders').select('id,subscription_id,entitlement_end')
      .eq('user_id', userId).eq('payment_mode', mode).eq('item_type', 'membership_plan')
      .eq('payment_channel', 'stripe').in('payment_method', ['card', 'card_cn'])
      .eq('status', 'refunded').eq('payment_status', 'refunded').not('fulfilled_at', 'is', null)
      .order('entitlement_end', { ascending: false }).limit(100),
  ]);
  if (orders.error || founderOrders.error || refundedOrders.error || !Array.isArray(refundedOrders.data)
    || !Array.isArray(orders.data) || !Array.isArray(founderOrders.data)
    || founderOrders.data.some(row => !['sold', 'reserved', 'review'].includes(row.qualification_state))) {
    throw new Error('PAY_WAFFO_MEMBERSHIP_UNAVAILABLE');
  }
  // auto_renew on the order is what was bought; a confirmed stop (methodCancel) only flips the
  // subscription's cancel_at_period_end, the same flag getEntitlements reads. Report the effective value.
  const candidates = orders.data as unknown as PaidMembership[];
  const holds = candidates.length ? await db.from('payment_disputes').select('order_id')
    .in('order_id', candidates.map(row => row.id)).eq('freeze_state', 'frozen') : { data: [], error: null };
  if (holds.error || !Array.isArray(holds.data)) throw new Error('PAY_WAFFO_MEMBERSHIP_UNAVAILABLE');
  const frozen = new Set(holds.data.map(row => row.order_id as string));
  const recent = candidates.filter(row => !frozen.has(row.id));
  const subscriptionIds = [...new Set([...recent, ...refundedOrders.data].map(row => row.subscription_id).filter(Boolean))];
  const subscriptions = subscriptionIds.length === 0 ? { data: [], error: null }
    : await db.from('user_subscriptions').select('id,status,cancel_at_period_end,method_cancel_requested_at,'
      + 'method_cancel_confirmed_at,current_period_end,credit_release_terminated_at')
      .eq('user_id', userId).in('id', subscriptionIds);
  if (subscriptions.error || !Array.isArray(subscriptions.data)) throw new Error('PAY_WAFFO_MEMBERSHIP_UNAVAILABLE');
  const states = new Map((subscriptions.data as SubscriptionState[]).map(row => [row.id, row]));
  if (recent.some(row => !states.has(row.subscription_id))) throw new Error('PAY_WAFFO_MEMBERSHIP_UNAVAILABLE');
  // Match pay_common_membership_facts: any later term blocks an older term's grace, even if that
  // later term was refunded. Looking only at completed/paid rows would resurrect the first term.
  const latestTerms = await Promise.all(subscriptionIds.map(async subscriptionId => {
    const latest = await db.from('payment_orders').select('id,status,payment_status,entitlement_end')
      .eq('user_id', userId).eq('payment_mode', mode).eq('subscription_id', subscriptionId)
      .not('entitlement_end', 'is', null).order('entitlement_end', { ascending: false }).limit(1).maybeSingle();
    if (latest.error || typeof latest.data?.entitlement_end !== 'string'
      || !Number.isFinite(Date.parse(latest.data.entitlement_end))) throw new Error('PAY_WAFFO_MEMBERSHIP_UNAVAILABLE');
    return [subscriptionId, latest.data] as const;
  }));
  const latestBySubscription = new Map(latestTerms);
  const stopped = (row: PaidMembership) => String(states.get(row.subscription_id)!.cancel_at_period_end) === 'true';
  // Same rule as pay_common_membership_facts: the latest paid term of a still-renewing card subscription (Waffo card,
  // Stripe card / card_cn) keeps access for 24 hours after its end while the renewal payment lands. Display only.
  const inGrace = (row: PaidMembership) => {
    const state = states.get(row.subscription_id)!;
    return Date.parse(row.entitlement_end) <= asOf(row)
      && Date.parse(row.entitlement_end) > asOf(row) - GRACE_MS
      && (row.payment_channel === 'waffo' && row.payment_method === 'card'
        || row.payment_channel === 'stripe' && ['card', 'card_cn'].includes(row.payment_method))
      && row.auto_renew === true && state.status === 'active' && !stopped(row)
      && !state.method_cancel_requested_at && !state.method_cancel_confirmed_at
      && !(Date.parse(latestBySubscription.get(row.subscription_id)?.entitlement_end ?? '') > Date.parse(row.entitlement_end));
  };
  const paid = recent.filter(row => (!clockTimes.has(row.id) || Date.parse(row.entitlement_start) <= asOf(row))
    && (Date.parse(row.entitlement_end) > asOf(row) || inGrace(row)));
  const memberships = paid.map(({ snapshotPrice, recurringPrice, snapshotCredits, snapshotBonus, ...row }) => {
    // Stripe keeps the pre-coupon list price. Waffo stores the first charge and the recurring price separately.
    const price = row.payment_channel === 'waffo' && row.offer_kind === 'gold_first30' && row.auto_renew
      ? recurringPrice : snapshotPrice;
    const contractPriceUsd = price && /^\d+(?:\.\d{1,2})?$/.test(price) && Number(price) > 0 ? Number(price) : null;
    return { ...row, contractPriceUsd, contractCredits: contractCredits(row.billing_cycle, snapshotCredits, snapshotBonus),
      // Legacy one-time renewals use the standard v1 schedule even after a catalog cutover.
      ...(row.pricingVersion === null && !row.auto_renew ? {
        renewalPrice: row.purchase_membership_level === 'gold' ? { monthly: 69, yearly: 621 } : { monthly: 29, yearly: 279 },
      } : {}),
      payment_method: row.provider_payment_method ?? row.payment_method,
      cancel_at_period_end: stopped(row),
      auto_renew: row.auto_renew === true && !stopped(row), inGrace: inGrace(row) };
  });
  // External refunds remain manual (Owner 10-14, reaffirmed 10-21): explain the existing admission
  // block; never cancel a provider subscription or relax duplicate-purchase checks from this read.
  const refundHold = memberships.length ? null : refundedOrders.data.find(row => {
    const state = states.get(row.subscription_id), latest = latestBySubscription.get(row.subscription_id);
    return state && latest && latest.id === row.id && latest.status === 'refunded' && latest.payment_status === 'refunded'
      && !(state.status === 'canceled' && state.credit_release_terminated_at)
      && (['active', 'trialing', 'past_due', 'incomplete', 'unpaid'].includes(state.status)
        || Date.parse(state.current_period_end ?? '') > (clockTimes.get(row.id) ?? now));
  });
  const refundState = refundHold ? states.get(refundHold.subscription_id)! : null;
  const refundRenewing = refundState && !['canceled', 'incomplete_expired'].includes(refundState.status)
    && String(refundState.cancel_at_period_end) !== 'true'
    && !refundState.method_cancel_requested_at && !refundState.method_cancel_confirmed_at;
  const refundedRenewalNotice = !refundHold ? null : refundRenewing ? {
    message: '这一期已退款，但旧订阅的自动续费还开着。请先在“管理订阅 / 取消续费”里停掉续费，或联系客服处理后再重新购买。',
    buttonLabel: '已退款，请先停止旧订阅续费',
  } : {
    message: '这一期已退款。请在“管理订阅 / 取消续费”里确认旧订阅已停止，或联系客服处理后再重新购买。',
    buttonLabel: '已退款，请先确认旧订阅或联系客服',
  };
  // For the purchase entry (PAY-STRIPE-MP step 5): the published terms version methodCheckout requires, and whether
  // the Gold first-month offer applies. The latter is display only: pay_waffo_admit_purchase decides at checkout,
  // also against other accounts of the same person (identity digests), which this read cannot see.
  // Gold as 0222 admission counts it: orders before 0170 have no purchase_membership_level, only metadata or the plan.
  const [terms, plans] = await Promise.all([
    db.from('system_settings').select('value').eq('key', 'payment_terms_version').maybeSingle(),
    db.from('membership_plans').select('id').eq('level', 'gold').limit(20),
  ]);
  if (!terms || terms.error || !plans || plans.error || !Array.isArray(plans.data)) throw new Error('PAY_WAFFO_MEMBERSHIP_UNAVAILABLE');
  const goldPlans = plans.data.map(row => String(row.id));
  const isGold = ['purchase_membership_level.eq.gold', 'metadata->>membershipLevel.eq.gold',
    ...(goldPlans.length ? [`item_id.in.(${goldPlans.join(',')})`] : [])].join(',');
  const gold = await db.from('payment_orders').select('id').eq('user_id', userId).eq('payment_mode', mode)
    .or(`and(or(${isGold}),or(payment_status.in.(paid,refunded,partially_refunded),fulfilled_at.not.is.null))`).limit(1);
  if (!gold || gold.error || !Array.isArray(gold.data)) throw new Error('PAY_WAFFO_MEMBERSHIP_UNAVAILABLE');
  const version = (terms.data as { value?: { version?: unknown } } | null)?.value?.version;
  // Historical sold slots never return to the pool, including refunds and cancellation.
  const occupied = founderOrders.data.length;
  const sold = founderOrders.data.filter(row => row.qualification_state === 'sold').length;
  if (occupied > 50) throw new Error('PAY_WAFFO_FOUNDER_CAPACITY_CONFLICT');
  const checkoutMethods = methodCheckoutMethods(env, routes);
  let founderRenewal: { itemId: string; subscriptionId: string; eligibleUntil: string; contractCredits: ReturnType<typeof contractCredits> } | null = null;
  // Wallet founders renew manually. Project the already-approved 7-day renewal window on the exact
  // staging deployment; the checkout admission RPC remains the authority when the button is used.
  if (checkoutMethods.length > 0) {
    const status = await readFounderStatus(db, userId);
    if ((status.state === 'active' || status.state === 'grace') && status.orderId) {
      const source = await db.from('payment_orders')
        .select('item_id,subscription_id,payment_method,payment_channel,offer_kind,auto_renew,snapshotCredits:purchase_snapshot->credits')
        .eq('id', status.orderId).eq('user_id', userId).eq('payment_mode', mode)
        .eq('status', 'completed').eq('payment_status', 'paid').eq('qualification_state', 'sold')
        .not('fulfilled_at', 'is', null).maybeSingle();
      if (source.error) throw new Error('PAY_WAFFO_MEMBERSHIP_UNAVAILABLE');
      const order = source.data as { item_id?: unknown; subscription_id?: unknown; payment_method?: unknown;
        payment_channel?: unknown; offer_kind?: unknown; auto_renew?: unknown; snapshotCredits?: number | null } | null;
      if (order && (order.payment_channel === 'waffo' && (order.auto_renew === false || status.state === 'grace')
        || order.payment_channel === 'stripe' && ['wechat_pay', 'alipay'].includes(String(order.payment_method)))
        && ['founder', 'founder_renewal'].includes(String(order.offer_kind))
        && typeof order.item_id === 'string' && typeof order.subscription_id === 'string') {
        const deadline = await db.rpc('pay_waffo_founder_deadline', { p_order: status.orderId });
        if (deadline.error) throw new Error('PAY_WAFFO_MEMBERSHIP_UNAVAILABLE');
        const eligibleUntil = typeof deadline.data === 'string' ? new Date(deadline.data) : null;
        if (eligibleUntil && Number.isFinite(eligibleUntil.getTime()) && eligibleUntil.getTime() > now) {
          founderRenewal = { itemId: order.item_id, subscriptionId: order.subscription_id, eligibleUntil: eligibleUntil.toISOString(),
            contractCredits: contractCredits('yearly', order.snapshotCredits) };
        }
      }
    }
  }
  // A failed renewal can still be retried after local access expires. Keep cancellation
  // independent of purchased time, including when new sales have switched to Stripe.
  const cancellable = mode === 'test' ? await db.from('user_subscriptions').select('id,membership_plan_id')
    .eq('user_id', userId).eq('payment_channel', 'waffo').eq('payment_mode', mode)
    .eq('cancel_at_period_end', 'false').is('method_cancel_confirmed_at', null)
    .in('status', ['active', 'past_due', 'trialing', 'unpaid', 'incomplete']) : { data: [], error: null };
  if (cancellable.error || !Array.isArray(cancellable.data)) throw new Error('PAY_WAFFO_MEMBERSHIP_UNAVAILABLE');
  const waffoCancellations = cancellable.data.map(row => ({
    subscription_id: String(row.id), purchase_membership_level: goldPlans.includes(row.membership_plan_id) ? 'gold' : 'pro',
  }));
  return { mode, routes, waffoCancellations, waffoPrimary: mode === 'test' && newPurchaseChannel(routes) === 'waffo',
    purchaseChannel: newPurchaseChannel(routes),
    // Staging wallet routes can also expose the entry; production readiness stays on the card path.
    checkoutReady: methodCheckoutReady(env, routes, undefined, mode),
    checkoutMethods,
    founder: { total: 50, sold, reserved: occupied - sold, available: 50 - occupied },
    memberships, founderRenewal, refundedRenewalNotice,
    termsVersion: typeof version === 'string' ? version : null,
    goldFirstMonthEligible: gold.data.length === 0,
    goldFirstMonthUsd: gold.data.length === 0 ? GOLD_FIRST_MONTH_CENTS / 100 : null,
    founderUsd: occupied < 50 ? FOUNDER_PRICE_CENTS / 100 : null,
  };
}
