/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import { fakeDb, payment } from './waffoTestHarness';
import { handleWaffoEvent } from './waffoEvents';
import type { WaffoOperationsClient } from './waffoTestOperationsClient';

function setup(period = 2) {
  const id = '00000000-0000-4000-8000-000000000001';
  const scope = { channel: 'waffo', mode: 'test', merchant_namespace: 'fixture' };
  const charge = payment({ periodNumber: period, amount: { amount: '7452', currency: 'USD' },
    snapshotAmountDetails: { total: '74.52', taxAmount: '5.52', currency: 'USD' },
    pspAmountDetails: { amount: '74.52', currency: 'USD' } }, { currentPeriodNumber: period });
  const rpc = vi.fn(async (name: string) => ({ data: name === 'pay_waffo_sync_stop' ? true : { state: 'fulfilled', id: 'case', freeze_state: 'frozen',
    subscription_id: 'sub', renewal_stop_state: 'pending' }, error: null }));
  const db = fakeDb({
    waffo_event_receipts: [{ ...scope, id: 'receipt', status: 'received' }],
    payment_orders: [{ id, ...scope, payment_channel: 'waffo', payment_mode: 'test', payment_method: 'card',
      amount_total: 6900, currency: 'usd', subscription_id: 'sub', auto_renew: true, purchase_snapshot: { tax_behavior: 'exclusive' } }],
    payment_provider_refs: [
      { ...scope, object_type: 'subscription', external_id: charge.orderId, subscription_id: 'sub' },
      { ...scope, object_type: 'checkout', external_id: 'cs_fixture', order_id: id },
      { ...scope, object_type: 'payment', external_id: charge.id, order_id: id },
    ],
  }, rpc);
  const provider = { merchant: 'fixture', mode: 'test' as const, storeId: 'STO_fixture',
    readPayment: vi.fn(async () => charge), readChargebacks: vi.fn().mockResolvedValue([]),
    readSubscription: vi.fn(async () => ({ orderId: charge.orderId, status: 'active' })),
    cancelSubscription: vi.fn(async () => ({ orderId: charge.orderId, status: 'canceling' })) };
  const run = (type: string) => handleWaffoEvent(db, provider as unknown as WaffoOperationsClient, {
    type, receiptId: 'receipt', requiresLookup: false, mode: 'test', merchant: 'fixture',
    refs: { paymentId: charge.id, orderId: charge.orderId },
  }, vi.fn());
  return { rpc, charge, provider, run };
}

describe('Waffo subscription notifications', () => {
  it.each([1, 2])('uses net price and a separate verified tax for period %i', async period => {
    const f = setup(period);
    await f.run('subscription.payment_succeeded');
    expect(f.rpc).toHaveBeenCalledWith('pay_waffo_apply_charge', expect.objectContaining({
      p_amount: 6900, p_period: period, p_tax: 552, p_product: 'PROD_fixture', p_payment: f.charge.id,
    }));
  });
  it('does not grant on inconsistent snapshot or a lifecycle event', async () => {
    const f = setup();
    f.charge.snapshotAmountDetails!.total = '75.00';
    await f.run('subscription.payment_succeeded');
    await f.run('subscription.renewed');
    expect(f.rpc).not.toHaveBeenCalledWith('pay_waffo_apply_charge', expect.anything());
  });
  it('only syncs a confirmed stop, not a stale cancellation event', async () => {
    const f = setup();
    await f.run('subscription.canceled');
    expect(f.rpc).not.toHaveBeenCalledWith('pay_waffo_sync_stop', expect.anything());
    f.provider.readSubscription.mockResolvedValue({ orderId: f.charge.orderId, status: 'canceling' });
    await f.run('subscription.canceling');
    expect(f.rpc).toHaveBeenCalledWith('pay_waffo_sync_stop', expect.objectContaining({ p_status: 'canceling' }));
  });
  it.each(['chargeback.filed', 'chargeback.updated'])('freezes and stops %s using scoped provider evidence', async type => {
    const f = setup();
    f.provider.readChargebacks.mockResolvedValue([{ id: 'CHB_fixture', paymentId: f.charge.id, orderId: f.charge.orderId,
      testMode: true, storeId: 'STO_fixture', amount: { currency: 'USD', amount: '6900' }, createdAt: f.charge.createdAt }]);
    await f.run(type);
    expect(f.rpc).toHaveBeenCalledWith('pay_failover_dispute_observed', expect.objectContaining({ p_dispute: 'CHB_fixture' }));
    expect(f.provider.cancelSubscription).toHaveBeenCalledWith(f.charge.orderId);
  });
});
