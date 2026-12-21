/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { ADMIN_USER_OVERVIEW_LIMITS, readAdminUserOverview } from './adminUserOverview';

type Call = { table: string; method: string; args: unknown[] };

function fakeDb(rows: Record<string, unknown[]>, errors: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const from = (table: string) => {
    const builder: Record<string, unknown> = {};
    for (const method of ['select', 'eq', 'order', 'limit']) {
      builder[method] = (...args: unknown[]) => { calls.push({ table, method, args }); return builder; };
    }
    builder.then = (resolve: (value: unknown) => unknown) => Promise.resolve(errors[table]
      ? { data: null, error: errors[table], count: null }
      : { data: rows[table] ?? [], error: null, count: (rows[table] ?? []).length }).then(resolve);
    return builder;
  };
  return { db: { from } as never, calls };
}

const USER = '11111111-1111-4111-8111-111111111111';

describe('admin user overview', () => {
  it('reads only this account, with explicit columns and a small fixed number of rows', async () => {
    const { db, calls } = fakeDb({});
    const overview = await readAdminUserOverview(db, USER);

    expect(overview).toEqual({ subscription: null, orders: [], ordersTotal: 0, transactions: [], tickets: [] });
    const tables = ['user_subscriptions', 'payment_orders', 'credit_transactions', 'tickets'];
    expect([...new Set(calls.map(call => call.table))]).toEqual(tables); // no plan lookup without a subscription
    for (const table of tables) {
      const own = calls.filter(call => call.table === table);
      expect(own.find(call => call.method === 'eq')?.args).toEqual(['user_id', USER]);
      expect(String(own.find(call => call.method === 'select')?.args[0])).not.toMatch(/(^|[\s,(])\*/);
    }
    const limit = (table: string) => calls.find(call => call.table === table && call.method === 'limit')?.args[0];
    expect(limit('user_subscriptions')).toBe(1);
    expect(limit('payment_orders')).toBe(ADMIN_USER_OVERVIEW_LIMITS.orders);
    expect(limit('credit_transactions')).toBe(ADMIN_USER_OVERVIEW_LIMITS.transactions);
    expect(limit('tickets')).toBe(ADMIN_USER_OVERVIEW_LIMITS.tickets);
    // payment and subscription rows never leave with provider ids or metadata
    const selected = calls.filter(call => call.method === 'select').map(call => String(call.args[0])).join(' ');
    expect(selected).not.toMatch(/stripe_|metadata|contract_snapshot|payment_amount_facts/);
  });

  it('names the plan of the latest subscription and keeps unknown amounts unknown', async () => {
    const { db } = fakeDb({
      user_subscriptions: [{ id: 's1', membership_plan_id: 'p1', billing_cycle: 'monthly', status: 'active',
        cancel_at_period_end: 'true', current_period_end: '2026-12-31T00:00:00Z', payment_channel: 'stripe' }],
      membership_plans: [{ id: 'p1', name: 'Gold', level: 'gold' }],
      payment_orders: [{ id: 'o1', item_type: 'membership_plan', billing_cycle: 'monthly', amount_total: null, currency: 'usd',
        status: 'cancelled', payment_status: 'unpaid', created_at: '2026-12-01T00:00:00Z', fulfilled_at: null }],
    });
    const overview = await readAdminUserOverview(db, USER);

    expect(overview.subscription).toEqual({ planName: 'Gold', level: 'gold', billingCycle: 'monthly', status: 'active',
      cancelAtPeriodEnd: true, currentPeriodEnd: '2026-12-31T00:00:00Z', paymentChannel: 'stripe' });
    expect(overview.orders).toEqual([{ id: 'o1', itemType: 'membership_plan', billingCycle: 'monthly', amountMinor: null,
      currency: 'usd', status: 'canceled', paymentStatus: 'unpaid', createdAt: '2026-12-01T00:00:00Z', fulfilledAt: null }]);
    expect(overview.ordersTotal).toBe(1);
  });

  it('reads the stop-renewal flag as the text the database stores', async () => {
    const flag = async (value: unknown) => (await readAdminUserOverview(fakeDb({ user_subscriptions: [{ id: 's1',
      membership_plan_id: null, billing_cycle: 'monthly', status: 'active', cancel_at_period_end: value,
      current_period_end: null, payment_channel: null }] }).db, USER)).subscription?.cancelAtPeriodEnd;
    expect(await flag('true')).toBe(true);
    expect(await flag('false')).toBe(false); // a non-empty string is not a yes
    expect(await flag(null)).toBe(false);
    expect(await flag(true)).toBe(true);
  });

  it('fails as a whole when one part cannot be read, instead of showing an empty list as if there were nothing', async () => {
    const { db } = fakeDb({}, { payment_orders: { code: '42501' } });
    await expect(readAdminUserOverview(db, USER)).rejects.toThrow('ADMIN_USER_OVERVIEW_READ_FAILED');
  });
});
