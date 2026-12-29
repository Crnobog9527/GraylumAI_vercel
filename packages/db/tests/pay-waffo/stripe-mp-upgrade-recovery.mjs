/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { transport } from '../monthly-refund/adapter.mjs';
import { provider } from '../monthly-refund/provider.mjs';

const api = createRequire(new URL('../../../api/package.json', import.meta.url));
const service = api('tsx/cjs/api').require('./src/services/payments/monthlyRefundService.ts', api.resolve('./package.json'));

// Real service and local transactions, one distinct Stripe customer per checkout.
export async function checkUpgradeRecovery(admin, actor, { prior, upgrade }, original) {
  const db = transport(admin);
  const gold = provider(upgrade), pro = provider(prior);
  const stripe = gold.stripe;
  pro.sub.cancel_at_period_end = true;
  pro.sub.customer = pro.charge.customer = pro.intent.customer = 'cus_pro';
  for (const f of [gold, pro]) {
    const amount = f === gold ? 62100 : 27900;
    f.invoice.customer = f.sub.customer;
    f.invoice.amount_paid = f.charge.amount = f.charge.amount_captured = f.intent.amount_received = amount;
    f.sub.items.data[0].price.recurring.interval = 'year';
  }
  const rows = [gold, pro];
  if (original) {
    pro.invoice.billing_reason = 'subscription_cycle';
    rows.push({ ...pro, invoice: { ...pro.invoice, id: original.terms.invoiceId, billing_reason: 'subscription_create',
      status_transitions: { paid_at: Date.parse(original.terms.paidAt) / 1000 } } });
  }
  stripe.invoices.list = async ({ subscription, customer }) => ({ has_more: false,
    data: rows.filter(f => subscription ? f.sub.id === subscription : f.sub.customer === customer).map(f => f.invoice) });
  stripe.invoicePayments.list = async ({ invoice }) => {
    const f = rows.find(r => r.invoice.id === invoice);
    return { has_more: false, data: [{ id: 'ip_' + invoice, object: 'invoice_payment', livemode: false,
      status: 'paid', amount_paid: f.invoice.amount_paid, currency: 'usd', invoice, status_transitions: f.invoice.status_transitions,
      payment: { type: 'payment_intent', payment_intent: f.intent.id } }] };
  };
  stripe.subscriptions.retrieve = async id => rows.find(f => f.sub.id === id).sub;
  stripe.paymentIntents.retrieve = async id => rows.find(f => f.intent.id === id).intent;
  stripe.charges.retrieve = async id => rows.find(f => f.charge.id === id).charge;
  stripe.refunds.list = async ({ charge }) => ({ has_more: false, data: rows.find(f => f.charge.id === charge).refunds });
  stripe.refunds.create = async ({ charge, amount, metadata }) => {
    assert.equal(charge, gold.charge.id);
    assert.equal(amount, 62100);
    gold.charge.amount_refunded = amount;
    gold.refunds.push({ id: 're_' + upgrade.order, object: 'refund', amount, currency: 'usd', charge,
      payment_intent: gold.intent.id, metadata, status: 'succeeded' });
    throw new Error('Lost response after acceptance');
  };
  const input = { orderId: upgrade.order, ticketId: upgrade.terms.ticketId, feePermitted: 'not_permitted', feeEvidence: 'fixture:law' };
  const quote = await service.quoteMonthlyRefund(db, stripe, actor, input);
  const intent = await service.approveMonthlyRefund(db, stripe, actor, { ...input, ...quote });
  assert.equal(intent.status, 'approved');
  const run = () => service.executeMonthlyRefund(db, stripe, actor, upgrade.order, intent.id);
  assert.equal((await run()).status, 'review_required');
  assert.equal(gold.refunds.length, 1);
  assert.equal((await run()).status, 'succeeded');
  assert.equal((await run()).status, 'succeeded');
  assert.equal(gold.refunds.length, 1);
  assert.deepEqual(gold.writes.map(w => w.stage), ['stop', 'cancel']);
  assert.deepEqual(pro.writes, []);
  const result = await admin.query(`select membership_level, current_period_end, cancel_at_period_end
    from profiles p join user_subscriptions s on s.user_id=p.id where s.id=$1`, [prior.sub]);
  assert.deepEqual(result.rows[0], { membership_level: 'pro', current_period_end: prior.end, cancel_at_period_end: 'true' });
}
