/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { prepareMethodPurchase, methodPurchaseInputSchema } from './methodPurchase';
import { buildWaffoCheckoutRequest, dispatchWaffoCheckout, WAFFO_CHECKOUT_TTL_SECONDS, type WaffoCheckoutOrder } from './waffoCheckout';
import { majorToCents } from './purchaseFacts';
import type { WaffoCheckoutCreate, WaffoOperationsClient } from './waffoTestOperationsClient';
import { WaffoFailure } from './waffoFailure';
import { MethodPurchaseRejected } from './methodPurchaseError';

/** The database admits a checkout window up to 31 minutes; the session itself lives 30. */
const CLAIM_WINDOW_MS = (WAFFO_CHECKOUT_TTL_SECONDS + 60) * 1000;
/** Recreate only inside the original claim window, keeping a margin before its end. */
const REPLAY_MARGIN_MS = 60 * 1000;
const MIN_RECREATE_SECONDS = 5 * 60;

/** Release unpaid card orders 40 minutes after checkout started (Owner decision 2026-10-11), so an abandoned
 * checkout does not block the next purchase or hold a founder seat. The database enforces timing. */
export async function closeExpiredWaffoCheckouts(db: Pick<SupabaseClient, 'from' | 'rpc'>, merchant: string, userId?: string, mode: 'test' | 'live' = 'test') {
  let query = db.from('payment_orders').select('id,user_id,auto_renew,checkout_request').eq('payment_channel', 'waffo')
    .in('payment_method', ['card', 'card_cn', 'alipay'])
    .eq('payment_mode', mode).eq('merchant_namespace', merchant).eq('qualification_state', 'reserved')
    .eq('payment_status', 'unpaid').is('purchase_closed_at', null)
    // Only rows old enough can qualify (dispatch never precedes creation); oldest first so the cap never starves them.
    .lt('created_at', new Date(Date.now() - 40 * 60 * 1000).toISOString()).order('created_at', { ascending: true });
  if (userId) query = query.eq('user_id', userId);
  const due = await query.limit(100);
  if (due.error) throw new Error('PAY_WAFFO_PERSISTENCE_UNAVAILABLE');
  let closed = 0;
  for (const row of (due.data ?? []) as { id: string; user_id: string; auto_renew?: boolean; checkout_request?: { purchaseMode?: string } }[]) {
    // One-time sessions require a provider terminal-unpaid lookup; a local TTL is not payment evidence.
    if (row.auto_renew === false || row.checkout_request?.purchaseMode === 'payment') continue;
    const result = await db.rpc('pay_waffo_close_card_checkout', { p_user: row.user_id, p_order: row.id, p_merchant: merchant, p_rejected: false });
    if (!result.error) closed += 1;
    else if (!/PAY_WAFFO_CLOSE_DENIED/.test(result.error.message ?? '')) throw new Error('PAY_WAFFO_PERSISTENCE_UNAVAILABLE');
  }
  return closed;
}

/** Checkout-path database failure with its stage and database reason (no row data) for logs. */
function databaseFailure(stage: string, error: { code?: string; message?: string } | null) {
  return new WaffoFailure('PAY_WAFFO_CHECKOUT_UNAVAILABLE', { category: 'database', stage,
    ...(error?.code ? { errorCode: String(error.code).slice(0, 40) } : {}),
    providerErrors: error?.message ? [{ layer: 'database', message: String(error.message).slice(0, 200) }] : undefined });
}

export async function createWaffoCardCheckout(input: {
  primary?: boolean; db: SupabaseClient; userId: string;
  provider: WaffoCheckoutCreate & Partial<Pick<WaffoOperationsClient, 'readRecurringProduct' | 'createIntroCoupon'>>
    & { merchant: string; mode: 'test' };
  appUrl: string; termsVersion: string; checkoutOrigin: string | undefined;
  purchase: z.infer<typeof methodPurchaseInputSchema>;
}) {
  const { db, provider, userId, purchase } = input;
  if (purchase.method !== 'card' || purchase.itemType !== 'membership_plan') throw new Error('PAY_WAFFO_METHOD_DENIED');
  if (provider.mode !== 'test' || !input.checkoutOrigin) throw new Error('PAY_WAFFO_TEST_CONFIG_UNAVAILABLE');
  await closeExpiredWaffoCheckouts(db, provider.merchant, userId);
  const order = await prepareMethodPurchase({ admin: db, userId, purchase, waffoPrimary: input.primary,
    merchantNamespace: provider.merchant, paymentMode: 'test', termsVersion: input.termsVersion });
  const product = await db.from('payment_provider_refs').select('external_id').eq('id', order.price_ref_id)
    .eq('channel', 'waffo').eq('merchant_namespace', provider.merchant).eq('mode', 'test').eq('object_type', 'price').maybeSingle();
  if (product.error || !product.data) throw new Error('PAY_WAFFO_PRICE_UNAVAILABLE');
  const providerRequest = buildWaffoCheckoutRequest({ order: order as WaffoCheckoutOrder, productId: product.data.external_id,
    merchantNamespace: provider.merchant, appUrl: input.appUrl });
  if (input.primary) {
    try {
      const actual = await provider.readRecurringProduct?.(providerRequest.productId);
      const prices = actual?.prices.filter(price => price.currency === 'USD');
      const price = prices?.[0]?.priceInfo;
      if (!order.auto_renew || order.mode !== 'subscription' || !providerRequest.priceSnapshot
        || !actual || actual.id !== providerRequest.productId || actual.status !== 'active'
        || actual.billingPeriod !== purchase.billingCycle || !price || prices?.length !== 1
        || price.taxCategory !== 'saas' || majorToCents(price.amount) !== majorToCents(providerRequest.priceSnapshot.amount)
        || providerRequest.withTrial || (order.offer_kind === 'gold_first30' && !provider.createIntroCoupon)) {
        throw new Error('PAY_WAFFO_PRICE_UNAVAILABLE');
      }
    } catch (error) {
      const closed = await db.rpc('pay_waffo_abort_before_dispatch', { p_user: userId, p_order: order.id,
        p_merchant: provider.merchant, p_expected: null });
      if (closed.error) throw databaseFailure('abort', closed.error);
      throw error;
    }
  }
  const latestExpiry = Date.now() + CLAIM_WINDOW_MS;
  let stored: Record<string, unknown> = providerRequest;
  let claimExpiry = latestExpiry;
  // Waffo has no checkout idempotency (official answer 2026-10-12): every create is a new, independently
  // payable session and a lost response cannot be looked up by our order id. The header is harmless but not
  // relied on. Only one session is ever bound and returned per order (bind refuses a second), so the buyer
  // can only reach one payment page; a duplicate first payment is still caught at delivery.
  const idempotencyKey = `graylum-checkout-${order.id}`;
  const create = async (request: Record<string, unknown>) => {
    try {
      const couponId = input.primary && order.offer_kind === 'gold_first30'
        ? await provider.createIntroCoupon!(providerRequest.productId, order.id) : undefined;
      return await provider.createCheckout(couponId ? { ...request, couponId } : request, idempotencyKey);
    } catch (error) {
      if (error instanceof Error && error.message === 'PAY_WAFFO_PROVIDER_REJECTED') {
        const closed = await db.rpc('pay_waffo_close_card_checkout', { p_user: userId, p_order: order.id,
          p_merchant: provider.merchant, p_rejected: true });
        if (closed.error) throw databaseFailure('close_rejected', closed.error);
      }
      throw error;
    }
  };
  const session = await dispatchWaffoCheckout({
    request: providerRequest,
    claimDispatch: async () => {
      const claimed = await db.rpc('pay_waffo_claim_checkout', { p_user: userId, p_order: order.id, p_merchant: provider.merchant,
        p_expires: new Date(latestExpiry).toISOString(), p_request: { orderId: order.id, userId, method: 'card',
          merchant: provider.merchant, mode: 'test', providerRequest } });
      if (claimed.error || typeof claimed.data?.dispatch !== 'boolean' || !claimed.data?.request?.providerRequest) {
        throw databaseFailure('claim', claimed.error);
      }
      stored = claimed.data.request.providerRequest;
      claimExpiry = Date.parse(claimed.data.expiresAt);
      return claimed.data.dispatch;
    },
    create,
    // A session already bound to this order is the buyer's page: never create another one for it.
    // Only an unbound dispatch (lost create response, no URL ever returned) is recreated, inside the window.
    recover: async () => {
      const bound = await db.from('payment_provider_refs').select('external_id').eq('order_id', order.id)
        .eq('object_type', 'checkout').eq('channel', 'waffo').eq('merchant_namespace', provider.merchant).eq('mode', 'test').maybeSingle();
      if (bound.error) throw databaseFailure('bound_read', bound.error);
      if (bound.data) throw new MethodPurchaseRejected('PAY_WAFFO_CHECKOUT_OPEN');
      // The claim's expiry is fixed at the first dispatch and bind refuses anything later, so the replacement
      // gets only the remaining lifetime; too little left means the order is simply released later.
      if (input.primary) return null; // Never recreate an uncertain payable session.
      const remaining = Math.floor((claimExpiry - REPLAY_MARGIN_MS - Date.now()) / 1000);
      return remaining >= MIN_RECREATE_SECONDS ? create({ ...stored, expiresInSeconds: remaining }) : null;
    },
    persist: async (result) => {
      const bound = await db.rpc('pay_waffo_bind_checkout', { p_user: userId, p_order: order.id, p_merchant: provider.merchant,
        p_checkout: result.sessionId, p_expires: result.expiresAt });
      if (bound.error) throw databaseFailure('bind', bound.error);
    },
    createdAfter: Date.now(), latestExpiry, allowedCheckoutOrigin: input.checkoutOrigin,
  }).catch((error: unknown) => {
    // An expired or mismatched replay is not a new purchase; the order is released after its window.
    if (error instanceof Error && ['PAY_WAFFO_CHECKOUT_CONFLICT', 'PAY_WAFFO_RECONCILIATION_REQUIRED'].includes(error.message)) return null;
    throw error;
  });
  if (!session) return { orderId: order.id, state: 'recovery_required' as const, url: null };
  return { orderId: order.id, state: 'open' as const, url: session.checkoutUrl };
}
