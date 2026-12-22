/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { WaffoOperationsClient } from './waffoTestOperationsClient';
import type { receiveWaffoWebhook } from './waffoWebhook';
import { holdWaffoChargebacks } from './waffoChargebacks';
import { processWaffoReceipt, stopRenewal } from './waffoPaymentDelivery';
import { reconcileWaffoRefund } from './waffoRefund';

type Receipt = Awaited<ReturnType<typeof receiveWaffoWebhook>>;

/** A status event may arrive after a later payment. Only a fresh read may stop renewal.
 * Neither a lifecycle event nor a refund notification is proof of a new payment. */
export async function handleWaffoEvent(db: SupabaseClient, provider: WaffoOperationsClient,
  receipt: Receipt, after: (id: string) => Promise<unknown>) {
  const { refs, type, merchant, mode, receiptId } = receipt;
  if (provider.mode !== mode || merchant !== provider.merchant) throw new Error('PAY_WAFFO_OPERATION_SCOPE');
  if (['payment.succeeded', 'onetime.payment_succeeded', 'subscription.payment_succeeded', 'order.completed'].includes(type)) {
    return processWaffoReceipt(db, provider, { id: receiptId, merchant, mode, refs }, after);
  }
  async function resolve(reason: string, review = false) {
    const result = await db.rpc('pay_waffo_resolve_receipt', { p_id: receiptId, p_merchant: merchant,
      p_state: review ? 'review' : 'applied', p_reason: reason });
    if (result.error) throw new Error('PAY_WAFFO_RECEIPT_UNAVAILABLE');
  }
  if (type.startsWith('chargeback.') && refs.paymentId) {
    const deadline = Date.now() + 20_000;
    const rows = await provider.readChargebacks(refs.paymentId, deadline);
    if (!rows.length || rows.some(row => row.paymentId !== refs.paymentId || row.orderId !== refs.orderId)) {
      throw new Error('PAY_WAFFO_DISPUTE_UNAVAILABLE');
    }
    const held = await holdWaffoChargebacks(db, { ...provider, listChargebacks: async () => rows }, deadline);
    if (!held.complete || held.findings.some(row => ['recovery_failed','chargeback_unmatched'].includes(row.kind))) {
      throw new Error('PAY_WAFFO_DISPUTE_UNAVAILABLE');
    }
    if (mode === 'test') {
      const payment = await provider.readPayment(refs.paymentId);
      if (!payment || payment.orderId !== refs.orderId || payment.id !== refs.paymentId || !payment.testMode) {
        throw new Error('PAY_WAFFO_OPERATION_SCOPE');
      }
      if (payment.subscriptionOrder?.storeId === provider.storeId && payment.subscriptionOrder.testMode) {
        await stopRenewal(provider, refs.orderId);
        await syncStop(db, merchant, refs.orderId, 'canceling');
      }
    }
    return resolve('chargeback_observed');
  }
  if (type === 'refund.succeeded' && refs.paymentId) {
    const ref = await db.from('payment_provider_refs').select('order_id').eq('channel', 'waffo')
      .eq('merchant_namespace', merchant).eq('mode', mode).eq('object_type', 'payment').eq('external_id', refs.paymentId).maybeSingle();
    if (ref.error) throw new Error('PAY_WAFFO_REFUND_LOOKUP');
    if (!ref.data) return resolve('refund_unmapped', true);
    const order = await db.from('payment_orders').select('refund_approval').eq('id', ref.data.order_id).single();
    if (order.error) throw new Error('PAY_WAFFO_REFUND_LOOKUP');
    if (!order.data.refund_approval?.idempotencyKey) return resolve('external_refund', true);
    const result = await reconcileWaffoRefund(db, provider, undefined, ref.data.order_id);
    if (result.status !== 'succeeded') throw new Error('PAY_WAFFO_REFUND_LOOKUP');
    return resolve('refund_confirmed');
  }
  if (mode === 'test' && type.startsWith('subscription.')) {
    const current = await provider.readSubscription(refs.orderId);
    if (current.orderId !== refs.orderId) throw new Error('PAY_WAFFO_OPERATION_SCOPE');
    if (['past_due','canceling','canceled'].includes(current.status)) await syncStop(db, merchant, refs.orderId, current.status);
    return resolve(current.status === 'past_due' ? 'past_due' : 'subscription_observed');
  }
  return resolve('other_event', true);
}

async function syncStop(db: SupabaseClient, merchant: string, id: string, status: string) {
  const result = await db.rpc('pay_waffo_sync_stop', { p_merchant: merchant, p_provider: id, p_status: status });
  if (result.error || result.data !== true) throw new Error('PAY_WAFFO_CANCEL_UNAVAILABLE');
}
