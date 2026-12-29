/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { beforeEach, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { handleCardRefund } from './cardRefundWebhook';
import { reconcileSubscriptionRefundFromStripeWebhook } from '../stripeFulfillment';

const state = vi.hoisted(() => ({ readIntent: vi.fn() }));
vi.mock('../stripe', () => ({ getStripeClient: () => ({ paymentIntents: { retrieve: state.readIntent } }) }));
vi.mock('../ownerAlerts', () => ({ notifyOwner: vi.fn() }));
vi.mock('./stripeTestClock', () => ({ refreshStripeTestClockOrder: vi.fn() }));
vi.mock('./stripeReferences', () => ({ findStripeReference: async () => ({ order_id: '11111111-1111-4111-8111-111111111111' }) }));

const orderId = '11111111-1111-4111-8111-111111111111';
const refundIntentId = '22222222-2222-4222-8222-222222222222';
const ours = { object: 'refund', id: 're_ours', charge: 'ch_pack', payment_intent: 'pi_pack', amount: 940,
  currency: 'usd', status: 'succeeded', created: 1792000000, metadata: { orderId, refundIntentId } };
const external = { ...ours, id: 're_external', metadata: {}, amount: 60 };
beforeEach(() => {
  state.readIntent.mockReset().mockImplementation(async (_id, options) => {
    if (options?.expand?.includes('invoice')) throw new Error('No such expandable property: invoice');
    return { id: 'pi_pack' };
  });
});
function setup() {
  const order = { id: orderId, item_type: 'credit_package', payment_method: 'card', payment_channel: 'stripe',
    merchant_namespace: 'acct_fixture', payment_mode: 'test', fulfilled_at: '2026-10-12',
    refund_approval: { id: refundIntentId, orderId, ticketId: '33333333-3333-4333-8333-333333333333',
      status: 'succeeded', currency: 'usd', netMinor: 940, cash: { chargeId: ours.charge, paymentIntentId: ours.payment_intent } } };
  const read = async () => ({ data: order, error: null });
  const q = { select: () => q, eq: () => q, single: read, maybeSingle: read, contains: () => q, limit: async () => ({ data: [] }) };
  const rpc = vi.fn(async () => ({ data: { status: 'succeeded', state: 'recorded' }, error: null }));
  const db = { from: () => q, rpc } as unknown as SupabaseClient;
  const list = vi.fn().mockResolvedValue({ data: [ours], has_more: false });
  const stripe = { accounts: { retrieveCurrent: async () => ({ id: 'acct_fixture' }) }, balance: { retrieve: async () => ({ livemode: false }) },
    refunds: { list, retrieve: async () => ours } } as unknown as Stripe;
  const event = { type: 'charge.refunded', data: { object: {
    id: ours.charge, payment_intent: ours.payment_intent, amount_refunded: 940, metadata: { orderId, itemType: order.item_type },
  } } } as unknown as Stripe.ChargeRefundedEvent;
  const run = async () => {
    if (!await handleCardRefund(db, stripe, { chargeId: event.data.object.id })) {
      await reconcileSubscriptionRefundFromStripeWebhook(db, event);
    }
  };
  return { run, rpc, list };
}
it('routes a charge without embedded refunds to the approved pack result, including a replay', async () => {
  const f = setup();
  await f.run();
  await f.run();
  expect(state.readIntent).not.toHaveBeenCalled();
  expect(f.rpc).toHaveBeenCalledTimes(2);
  expect(f.rpc).toHaveBeenCalledWith('pay_common_package_refund_result', expect.objectContaining({
    p_order: orderId, p_intent: refundIntentId, p_refund: expect.objectContaining({ id: ours.id }) }));
});
it('handles both pages of mixed approved and external cash once each', async () => {
  const f = setup();
  f.list.mockResolvedValueOnce({ data: [external], has_more: true });
  await f.run();
  expect(f.list).toHaveBeenLastCalledWith({ charge: ours.charge, limit: 100, starting_after: external.id });
  expect(f.rpc).toHaveBeenCalledTimes(2);
  expect(f.rpc).toHaveBeenCalledWith('pay_common_package_refund_result', expect.objectContaining({ p_intent: refundIntentId }));
  expect(f.rpc).toHaveBeenCalledWith('pay_stripe_mp_record_external_refund', expect.objectContaining({ p_refund: external.id }));
});
it.each([{}, { data: [], has_more: true }, { data: [], has_more: false }, { data: [ours] },
  { data: [ours], has_more: false }])('fails before writing when refund history is incomplete or repeated %j', async page => {
  const f = setup();
  f.list.mockResolvedValueOnce({ data: [ours], has_more: true }).mockResolvedValueOnce(page);
  await expect(f.run()).rejects.toThrow('PAY_STRIPE_MP_REFUND_LIST_INCOMPLETE');
  expect(f.rpc).not.toHaveBeenCalled();
});
it('propagates a failed provider read for retry', async () => {
  const f = setup();
  f.list.mockRejectedValueOnce(new Error('unavailable'));
  await expect(f.run()).rejects.toThrow('unavailable');
  expect(f.rpc).not.toHaveBeenCalled();
});
