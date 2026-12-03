/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ADMIN_ORDER_SEARCH_USER_LIMIT, listAdminPaymentOrders } from './adminOrders';

type Call = { table: string; method: string; args: unknown[] };
const USER = '11111111-1111-4111-8111-111111111111';
const ORDER = '22222222-2222-4222-8222-222222222222';
const row = { id: ORDER, user_id: USER, merchant_namespace: 'private-merchant', metadata: { private: true },
  item_type: 'credit_package', payment_channel: 'stripe', payment_mode: 'test', status: 'completed', payment_status: 'paid',
  amount_total: 1200, currency: 'usd' };
const profile = { id: USER, nickname: '阿甲', email: 'a@example.com', phone: null };
const docs = { invoiceNumber: null, invoicePdfUrl: null, hostedInvoiceUrl: null, receiptUrl: 'https://pay.stripe.com/example' };

function fakeDb(answers: { orders?: unknown[]; profiles?: unknown[]; error?: string }) {
  const calls: Call[] = [];
  const from = (table: string) => {
    const builder: Record<string, unknown> = {};
    for (const method of ['select', 'eq', 'or', 'in', 'order', 'limit', 'range']) {
      builder[method] = (...args: unknown[]) => { calls.push({ table, method, args }); return builder; };
    }
    builder.then = (resolve: (value: unknown) => unknown) => {
      const data = table === 'payment_orders' ? answers.orders ?? [row] : answers.profiles ?? [profile];
      return Promise.resolve(answers.error === table ? { data: null, error: { message: 'private database detail' }, count: null }
        : { data, error: null, count: data.length }).then(resolve);
    };
    return builder;
  };
  const of = (table: string, method: string) => calls.filter(call => call.table === table && call.method === method).map(call => call.args);
  return { db: { from } as unknown as Pick<SupabaseClient, 'from'>, calls, of };
}
const list = (db: Pick<SupabaseClient, 'from'>, input: Partial<Parameters<typeof listAdminPaymentOrders>[1]> = {}) =>
  listAdminPaymentOrders(db, { offset: 0, limit: 20, ...input }, async () => docs);

describe('admin order list', () => {
  it('pages the orders and names who placed each, without the merchant namespace or raw metadata', async () => {
    const f = fakeDb({});
    const result = await list(f.db, { offset: 20, limit: 10 });
    expect(f.of('payment_orders', 'range')).toEqual([[20, 29]]);
    expect(result.total).toBe(1);
    expect(result.items[0]).toMatchObject({ id: ORDER, paymentChannel: 'stripe', documentStatus: 'available', amountMinor: 1200,
      user: { id: USER, nickname: '阿甲', email: 'a@example.com', phone: null } });
    expect(JSON.stringify(result)).not.toContain('private');
    // the account is read with four named columns, for the accounts on this page only
    expect(f.of('profiles', 'select')).toEqual([['id, nickname, email, phone']]);
    expect(f.of('profiles', 'in')).toEqual([['id', [USER]]]);
    expect(f.of('payment_orders', 'eq')).toEqual([]);
  });

  it('keeps an order visible when its account cannot be found, naming no one', async () => {
    const result = await list(fakeDb({ profiles: [] }).db);
    expect(result.items[0]).toMatchObject({ id: ORDER, user: null });
  });

  it('narrows to one account for the link from the user detail', async () => {
    const f = fakeDb({});
    await list(f.db, { userId: USER });
    expect(f.of('payment_orders', 'eq')).toEqual([['user_id', USER]]);
  });

  it('searches by email, nickname or phone through the accounts it means, and reads no order when no account matches', async () => {
    const found = fakeDb({});
    await list(found.db, { search: ' 阿甲 ' });
    expect(found.of('profiles', 'or')).toEqual([['email.ilike.%阿甲%,nickname.ilike.%阿甲%']]);
    expect(found.of('profiles', 'limit')).toEqual([[ADMIN_ORDER_SEARCH_USER_LIMIT]]);
    expect(found.of('payment_orders', 'in')).toEqual([['user_id', [USER]]]);

    const none = fakeDb({ profiles: [] });
    await expect(list(none.db, { search: 'nobody' })).resolves.toEqual({ items: [], total: 0 });
    expect(none.calls.some(call => call.table === 'payment_orders')).toBe(false);
  });

  it('treats a pasted number as an order number or an account number, never as text for a filter', async () => {
    const f = fakeDb({});
    await list(f.db, { search: ORDER.toUpperCase() });
    expect(f.of('payment_orders', 'or')).toEqual([[`id.eq.${ORDER},user_id.eq.${ORDER}`]]);
    expect(f.of('profiles', 'or')).toEqual([]);
    // characters a filter would read as syntax never reach it
    const odd = fakeDb({});
    await list(odd.db, { search: 'a,b(c)*%' });
    expect(String(odd.of('profiles', 'or')[0][0])).not.toMatch(/[()*]|a,b/);
  });

  it.each(['payment_orders', 'profiles'])('reports a failed read of %s as unavailable, without database details', async table => {
    const error = await list(fakeDb({ error: table }).db).catch((cause: unknown) => cause);
    expect(error).toMatchObject({ message: '订单暂时无法读取，请稍后重试' });
    expect(JSON.stringify(error)).not.toContain('private database detail');
  });
});
