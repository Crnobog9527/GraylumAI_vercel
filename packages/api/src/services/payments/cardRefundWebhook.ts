/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveStripeScope } from './stripeCheckoutPersistence';
import { findCardOrderForPayment } from './cardPaymentLookup';
import { recordPackageRefund } from './packageRefund';
import { reconcileMonthlyRefundForOrder } from './monthlyRefundWebhook';
import type { MonthlyStripe } from './monthlyRefundProvider';
import { findStripeReference } from './stripeReferences';
import type { StripeScope } from './purchaseFacts';
import { PAYMENT_EVIDENCE_CONFLICT } from './stripeWebhookError';
import { refreshStripeTestClockOrder } from './stripeTestClock';
import { closeRefundedTestClockOrder } from './stripeTestClockClose';
import { logger } from '../../lib/logger';
import { notifyOwner, type OwnerAlertFacts } from '../ownerAlerts';

const id = (value: string | { id: string } | null | undefined) => typeof value === 'string' ? value : value?.id ?? null;

type RefundStripe = Pick<Stripe, 'refunds' | 'charges' | 'invoicePayments' | 'paymentIntents' | 'invoices' | 'subscriptions'
  | 'accounts' | 'balance'>;
type RefundResult = { state: 'refunded' | 'recorded' | 'partial_review' | 'pack_review'; duplicate: boolean; renewing?: boolean;
  creditsShortfall?: number; packageId?: string; packCredits?: number; balance?: number;
  creditsTakenBack?: number; refundedMinor?: number; chargedMinor?: number };
type RefundAlert = OwnerAlertFacts['refund'];
const num = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
/** ALERT-FEISHU: the Owner's Feishu message for an external refund; never throws, sent once per refund and state. */
const ownerRefund = (facts: Pick<RefundAlert, 'orderId' | 'refundId' | 'state'> & Partial<RefundAlert>) => notifyOwner('refund', {
  orderKind: '', refundedMinor: null, chargedMinor: null, currency: null, creditsTakenBack: null, creditsShortfall: null, ...facts });

/** Refund events (charge.refunded, refund.*, charge.refund.updated) of PAY-STRIPE-MP card orders. A refund we did not
 * approve is an external refund fact (Link support, Stripe after 48 hours, a Dashboard refund): each succeeded refund
 * is recorded once by pay_stripe_mp_record_external_refund (0247), which ends the order only when fully refunded.
 * Each refund is classified on its own: ours (our approval flows tag them with refundIntentId) are left to the existing
 * refund path, external ones are recorded here. Our approved monthly refund of a card subscription (step 4b-2) is
 * recorded here through the monthly refund flow, since the legacy path cannot map a card order (no stored Stripe ids).
 * Returns false when the payment is not a card or wallet order of these paths (legacy, off-site) or the event also carries
 * a single pack refund event that the existing approval path handles. */
export async function handleCardRefund(db: SupabaseClient, stripe: RefundStripe, input: { refundId?: string; chargeId?: string },
  alert: () => void = () => {}) {
  const scope = await resolveStripeScope(stripe as unknown as Stripe);
  const refunds = input.refundId ? [await stripe.refunds.retrieve(input.refundId)]
    : input.chargeId ? await listChargeRefunds(stripe, input.chargeId) : [];
  if (!refunds.length) return false;
  for (const refund of refunds) {
    if (refund.object !== 'refund' || (input.refundId && refund.id !== input.refundId)) throw new Error(PAYMENT_EVIDENCE_CONFLICT);
  }
  const external = refunds.filter(refund => !refund.metadata?.refundIntentId);
  const ours = refunds.filter(refund => refund.metadata?.refundIntentId);
  const chargeId = input.chargeId ?? id(refunds[0]!.charge);
  const paymentIntentId = id(refunds[0]!.payment_intent);
  if (refunds.some(refund => id(refund.charge) !== chargeId || id(refund.payment_intent) !== paymentIntentId)) {
    throw new Error(PAYMENT_EVIDENCE_CONFLICT);
  }
  const match = await findCardOrderForPayment(db, stripe, scope, { chargeId, paymentIntentId }, { includeWalletMembership: true, includeWalletPacks: true });
  if (match && !match.order.fulfilled_at
    && await closeRefundedTestClockOrder(db, stripe as Stripe, scope, match.order.id)) return true;
  let oursHandled = 0;
  for (const refund of match ? ours : []) {
    if (refund.metadata?.orderId !== match!.order.id) throw new Error(PAYMENT_EVIDENCE_CONFLICT);
    // charge.refunded need not embed refunds. Use the full provider list before falling back to legacy invoice lookup.
    // The result RPC verifies the approval, charge, payment and amount and is idempotent across event types.
    if (input.chargeId && match!.kind === 'pack') {
      await recordPackageRefund(db, stripe, match!.order.id, refund);
      oursHandled++;
      continue;
    }
    const monthly = await reconcileMonthlyRefundForOrder(db, match!.order.id, refund.id, stripe as unknown as MonthlyStripe);
    if (monthly.handled) oursHandled++;
  }
  // An order whose monthly refund is approved or running (step 4b-2) owns its cash: external refunds (Link, Dashboard)
  // are persisted on that intent as one conflict for review, carrying the charge's whole refunded amount read from
  // Stripe (so no refund is lost, whatever the order or number of refunds), never also booked as external refunds here.
  // Only a succeeded external refund moved cash and makes the (permanent) conflict. A pending one may still fail or be
  // canceled: it is not recorded yet, but no refund of ours is sent meanwhile (the provider read refuses a foreign
  // refund that has not failed), and its success event records the conflict then.
  const movingCash = external.filter(refund => refund.status === 'succeeded');
  if (match && movingCash.length) {
    const monthly = await reconcileMonthlyRefundForOrder(db, match.order.id, null, stripe as unknown as MonthlyStripe);
    if (monthly.handled) {
      logger.error('billing', 'stripe_mp_external_refund_during_monthly_refund', { orderId: match.order.id,
        refundIds: movingCash.map(refund => refund.id), action: '月付退款进行中又收到外部退款：已按这笔扣款的退款总额记为冲突，请人工核对' });
      alert();
      await ownerRefund({ orderId: match.order.id, refundId: movingCash.map(refund => refund.id).sort().join(','), orderKind: match.kind,
        state: 'during_monthly_refund' });
      return oursHandled === ours.length;
    }
  }
  if (!external.length) return ours.length > 0 && oursHandled === ours.length;
  if (!match) {
    const intent = paymentIntentId ?? (chargeId ? id((await stripe.charges.retrieve(chargeId)).payment_intent) : null);
    // A card order whose payment is not recorded yet: Stripe retries until the payment (and its reference) exists,
    // so the refund is never lost and the payment cannot be granted after it.
    const awaiting = await cardOrderAwaitingPayment(db, stripe, intent);
    if (awaiting && await closeRefundedTestClockOrder(db, stripe as Stripe, scope, awaiting)) return true;
    if (awaiting) throw new Error('PAY_STRIPE_MP_FIRST_PAYMENT_PENDING');
    // No local order references this payment at all (a lost mapping, an off-site charge): the legacy path would only
    // fail the webhook again and again. Alert it for manual review (which order, membership, credits) and acknowledge.
    const succeeded = external.filter(refund => refund.status === 'succeeded');
    if (external.length === refunds.length && succeeded.length && !await referencedPayment(db, stripe, scope, intent)) {
      const refundIds = succeeded.map(refund => refund.id).sort();
      logger.error('billing', 'stripe_mp_refund_unmatched', { refundIds, dedupKey: `stripe-mp-refund-unmatched:${refundIds.join(',')}`,
        action: '外部退款找不到任何本地订单：请人工核对这笔付款属于哪个订单，并处理会员和积分' });
      alert();
      await ownerRefund({ orderId: 'unmatched', refundId: refundIds.join(','), state: 'unmatched' });
      return true;
    }
    return false;
  }
  await refreshStripeTestClockOrder(db, stripe as Stripe, scope, match.order.id);
  // Oldest first, so the refund that completes a full refund is the one that ends the order.
  for (const refund of [...external].sort((a, b) => a.created - b.created)) {
    if (refund.status !== 'succeeded') continue;
    const recorded = await db.rpc('pay_stripe_mp_record_external_refund', { p_order: match.order.id, p_merchant: scope.merchant,
      p_payment: match.paymentId, p_refund: refund.id, p_amount: refund.amount, p_currency: refund.currency,
      p_refunded_at: new Date(refund.created * 1000).toISOString() });
    if (recorded.error || !recorded.data) throw new Error('PAY_STRIPE_MP_REFUND_UNAVAILABLE', { cause: recorded.error });
    await reportRefund(match.order.id, match.kind, { id: refund.id, currency: refund.currency, amount: refund.amount },
      recorded.data as RefundResult, alert);
  }
  // Another refund of ours in the same event still goes through its approval flow on the existing path.
  return oursHandled === ours.length;
}

/** Every refund of the charge; an incomplete list fails the webhook (Stripe retries) instead of acknowledging it. */
async function listChargeRefunds(stripe: RefundStripe, chargeId: string) {
  const refunds: Stripe.Refund[] = [];
  const ids = new Set<string>();
  let after: string | undefined;
  for (let page = 0; page < 10; page++) {
    const rows = await stripe.refunds.list({ charge: chargeId, limit: 100, ...(after ? { starting_after: after } : {}) });
    if (!Array.isArray(rows.data) || !rows.data.length || typeof rows.has_more !== 'boolean') break;
    for (const row of rows.data) {
      if (!row.id || ids.has(row.id)) throw new Error('PAY_STRIPE_MP_REFUND_LIST_INCOMPLETE');
      ids.add(row.id);
      refunds.push(row);
    }
    if (!rows.has_more) return refunds;
    after = rows.data[rows.data.length - 1]!.id;
  }
  throw new Error('PAY_STRIPE_MP_REFUND_LIST_INCOMPLETE');
}

/** Alerts follow the persisted state, also on a replay: a delivery that crashed before alerting is alerted on retry. */
async function reportRefund(orderId: string, kind: string, refund: { id: string; currency: string; amount: number }, result: RefundResult,
  alert: () => void) {
  const refundId = refund.id;
  // Stable across replays of the same refund, so repeated alerts can be told apart from new ones.
  const dedupKey = `stripe-mp-external-refund:${result.state}:${orderId}:${refundId}`;
  // A replay (duplicate) returns no amounts or credits: the refund's own amount is shown, and unknown credits stay unknown (null),
  // never read as zero.
  const owner = (state: RefundAlert['state']) => ownerRefund({ orderId, refundId, orderKind: kind, state, currency: refund.currency,
    refundedMinor: num(result.refundedMinor) ?? num(refund.amount), chargedMinor: num(result.chargedMinor),
    creditsTakenBack: num(result.creditsTakenBack), creditsShortfall: num(result.creditsShortfall) });
  if (result.state === 'partial_review') {
    logger.error('billing', 'stripe_mp_external_refund_partial', { orderId, kind, dedupKey, replay: result.duplicate,
      action: '部分外部退款：已记账，会员和积分未改动，请人工核对' });
    alert();
    await owner('partial_review');
    return;
  }
  if (result.state === 'pack_review') {
    // Packs are not tracked per source yet: a person decides how many credits to take back (MASTER_PLAN item 47).
    logger.error('billing', 'stripe_mp_external_refund_pack', { orderId, dedupKey, replay: result.duplicate, packageId: result.packageId,
      packCredits: result.packCredits, balance: result.balance, action: '积分包已被外部全额退款：请按积分包积分和当前余额人工决定收回多少' });
    alert();
    await owner('pack_review');
    return;
  }
  if (result.state !== 'refunded') return;
  if (result.creditsShortfall) logger.error('billing', 'stripe_mp_external_refund_shortfall', { orderId, kind,
    shortfall: result.creditsShortfall });
  if (result.renewing) {
    logger.error('billing', 'stripe_mp_external_refund_still_renewing', { orderId, kind, dedupKey, replay: result.duplicate,
      action: '该订阅仍在续费，请确认是否需要停续费' });
    alert();
  }
  // One message per refund: a renewing subscription is the more urgent wording of the same refund.
  await owner(result.renewing ? 'renewing' : 'refunded');
}

/** Whether any local order references this PaymentIntent, or an invoice it paid (the references the legacy refund path
 * looks its order up by). */
async function referencedPayment(db: SupabaseClient, stripe: RefundStripe, scope: StripeScope, intent: string | null) {
  if (!intent) return false;
  if (await findStripeReference(db, 'payment', intent, scope)) return true;
  const payments = await stripe.invoicePayments.list({ payment: { type: 'payment_intent', payment_intent: intent }, limit: 10 });
  for (const row of payments.data) {
    const invoice = id(row.invoice);
    if (invoice && (await findStripeReference(db, 'payment', invoice, scope) || await findStripeReference(db, 'invoice', invoice, scope))) {
      return true;
    }
  }
  return false;
}

/** True when the payment belongs to a card (or wallet membership) order whose payment has not been recorded yet: a credit pack's
 * PaymentIntent, or a subscription invoice's subscription, names an order paid by card. */
async function cardOrderAwaitingPayment(db: Pick<SupabaseClient, 'from'>, stripe: RefundStripe, paymentIntentId: string | null) {
  if (!paymentIntentId) return false;
  const intent = await stripe.paymentIntents.retrieve(paymentIntentId);
  let orderId: string | null = intent.metadata?.orderId ?? null;
  if (!orderId) {
    const payments = await stripe.invoicePayments.list({ payment: { type: 'payment_intent', payment_intent: paymentIntentId },
      status: 'paid', limit: 1 });
    const invoiceId = id(payments.data[0]?.invoice);
    const invoice = invoiceId ? await stripe.invoices.retrieve(invoiceId) : null;
    const subscriptionId = id(invoice?.parent?.subscription_details?.subscription);
    orderId = subscriptionId ? (await stripe.subscriptions.retrieve(subscriptionId)).metadata?.orderId ?? null : null;
  }
  if (!orderId || !/^[0-9a-f-]{36}$/i.test(orderId)) return false;
  const order = await db.from('payment_orders').select('payment_method,payment_channel,item_type').eq('id', orderId).maybeSingle();
  if (order.error) throw new Error('PAY_WAFFO_PERSISTENCE_UNAVAILABLE', { cause: order.error });
  // R7 (0298): a wallet one-time membership is settled by this handler too, so its refund also waits for the payment.
  const eligible = order.data?.payment_channel === 'stripe' && (['card', 'card_cn'].includes(order.data.payment_method)
    || order.data.item_type === 'membership_plan' && ['wechat_pay', 'alipay'].includes(order.data.payment_method));
  return eligible ? orderId : null;
}


// Stripe financial webhook entry: disputes share this module's original payment lookup.
export { handlePaymentDispute } from './disputes';
