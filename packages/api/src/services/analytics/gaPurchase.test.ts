/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CHECKOUT_VALUE_BUDGET_MS, checkoutValue, effectiveRequestTime, gaServerConfig, parseGaCheckoutIds, purchaseEvent, reportGaPurchase, storeCheckoutRefs,
  takeCheckoutRefs, withdrawGaConsent } from './gaPurchase';

const env = { NEXT_PUBLIC_GA4_MEASUREMENT_ID: 'G-TEST1234', GA4_API_SECRET: 'secret-value-123' };
const ids = { clientId: '123456789.1700000000', sessionId: '1700000000' };
const order = { id: '00000000-0000-4000-8000-0000000000aa', item_id: 'plan-1', item_type: 'credit_package',
  billing_cycle: 'one_time', amount_total: 1799, offer_kind: 'standard', method_transition: null };

function db(taken: unknown = ids, error: unknown = null) {
  const rpc = vi.fn().mockResolvedValue({ data: taken, error });
  return { rpc, client: { rpc } as unknown as SupabaseClient };
}
const ok = () => vi.fn().mockResolvedValue({ ok: true, status: 204 });
beforeEach(() => vi.restoreAllMocks());

describe('parseGaCheckoutIds', () => {
  it('accepts only GA formats', () => {
    expect(parseGaCheckoutIds(ids)).toEqual(ids);
    for (const bad of [null, 'x', { clientId: 'someone@example.com', sessionId: '1' }, { clientId: '1.2', sessionId: 'abc' },
      { clientId: `${'1'.repeat(21)}.1`, sessionId: '1' }, { clientId: '1.1', sessionId: 1 }, { clientId: 'Alice.Smith', sessionId: '1' }]) {
      expect(parseGaCheckoutIds(bad)).toBeNull();
    }
  });
});

describe('gaServerConfig', () => {
  it('needs both a measurement ID and an API secret', () => {
    expect(gaServerConfig(env)).toEqual({ measurementId: 'G-TEST1234', apiSecret: 'secret-value-123' });
    expect(gaServerConfig({ NEXT_PUBLIC_GA4_MEASUREMENT_ID: 'G-TEST1234' })).toBeNull();
    expect(gaServerConfig({ GA4_API_SECRET: 'secret-value-123' })).toBeNull();
  });
});

describe('purchaseEvent', () => {
  it('reports the exact pre-tax amount and never the order, user or email', () => {
    const event = purchaseEvent(order, ids, 'random-tx');
    expect(event.events[0]!.params.value).toBe(17.99);
    expect(event.events[0]!.params).toMatchObject({ transaction_id: 'random-tx', currency: 'USD', session_id: '1700000000',
      engagement_time_msec: 1, items: [{ item_id: 'plan-1' }] });
    expect(JSON.stringify(event)).not.toContain(order.id);
    expect(purchaseEvent({ ...order, amount_total: 49600 }, ids, 't').events[0]!.params.value).toBe(496);
    expect(purchaseEvent({ ...order, amount_total: 5 }, ids, 't').events[0]!.params.value).toBe(0.05);
  });
});

describe('reportGaPurchase', () => {
  it('sends one event with a fresh transaction ID for the taken ids', async () => {
    const fetch = ok();
    expect(await reportGaPurchase(order, ids, { fetch, env, newId: () => 'tx-1' })).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('https://www.google-analytics.com/mp/collect?measurement_id=G-TEST1234&api_secret=secret-value-123');
    expect(JSON.parse(init.body).events[0].params.transaction_id).toBe('tx-1');
  });

  it('sends nothing without consent ids, configuration, or for a founder renewal', async () => {
    for (const [taken, config, extra] of [[null, env, {}], [ids, {}, {}], [ids, env, { method_transition: 'founder_renewal' }]] as const) {
      const fetch = ok();
      expect(await reportGaPurchase({ ...order, ...extra }, taken, { fetch, env: config })).toBe(false);
      expect(fetch).not.toHaveBeenCalled();
    }
  });

  it('never throws: network and HTTP failures are swallowed', async () => {
    expect(await reportGaPurchase(order, ids, { fetch: vi.fn().mockRejectedValue(new Error('net')), env })).toBe(false);
    expect(await reportGaPurchase(order, ids, { fetch: vi.fn().mockResolvedValue({ ok: false, status: 400 }), env })).toBe(false);
  });
});

describe('takeCheckoutRefs (ANALYTICS-A7S)', () => {
  const visitor = '0123456789abcdef0123456789abcdef';
  it('takes the refs once and returns GA ids and the A7s visitor id in their formats only', async () => {
    const d = db({ ...ids, a7sVisitor: visitor });
    expect(await takeCheckoutRefs(d.client, order.id)).toEqual({ ga: ids, a7sVisitor: visitor });
    expect(d.rpc).toHaveBeenCalledWith('analytics_take_checkout_ids', { p_order: order.id });
    expect(await takeCheckoutRefs(db({ clientId: null, sessionId: null, a7sVisitor: visitor }).client, order.id))
      .toEqual({ ga: null, a7sVisitor: visitor });
    expect(await takeCheckoutRefs(db({ ...ids, a7sVisitor: 'x@y.z' }).client, order.id)).toEqual({ ga: ids, a7sVisitor: null });
    expect(await takeCheckoutRefs(db(null).client, order.id)).toEqual({ ga: null, a7sVisitor: null });
  });
  it('never throws', async () => {
    expect(await takeCheckoutRefs(db(null, { message: 'down' }).client, order.id)).toEqual({ ga: null, a7sVisitor: null });
  });
});

describe('store and withdraw', () => {
  const visitor = '0123456789abcdef0123456789abcdef';
  it('stores only well-formed ids and never throws', async () => {
    const d = db(true);
    const requestedAt = new Date('2026-10-17T10:00:00Z');
    expect(await storeCheckoutRefs(d.client, 'user', 'order', { ga: ids }, requestedAt)).toBe(true);
    expect(d.rpc).toHaveBeenCalledWith('analytics_store_checkout_refs', { p_user: 'user', p_order: 'order',
      p_client: ids.clientId, p_session: ids.sessionId, p_a7s: null, p_requested_at: '2026-10-17T10:00:00.000Z' });
    const both = db(true);
    expect(await storeCheckoutRefs(both.client, 'user', 'order', { ga: ids, a7sVisitor: { id: visitor, capturedAt: '2026-10-17T09:59:00Z' } },
      requestedAt)).toBe(true);
    // The earliest capture time counts, so neither id can outlive a withdrawal that came after it was read.
    expect(both.rpc).toHaveBeenCalledWith('analytics_store_checkout_refs', expect.objectContaining({ p_client: ids.clientId, p_a7s: visitor,
      p_requested_at: '2026-10-17T09:59:00.000Z' }));
    const a7sOnly = db(true);
    expect(await storeCheckoutRefs(a7sOnly.client, 'user', 'order', { a7sVisitor: { id: visitor, capturedAt: '2026-10-17T09:58:00Z' } },
      requestedAt)).toBe(true);
    expect(a7sOnly.rpc).toHaveBeenCalledWith('analytics_store_checkout_refs', { p_user: 'user', p_order: 'order',
      p_client: null, p_session: null, p_a7s: visitor, p_requested_at: '2026-10-17T09:58:00.000Z' });
    // ANALYTICS-A7S review: an untimed, skewed or bare visitor id is dropped (it could predate a withdrawal).
    for (const bad of [visitor, { id: visitor }, { id: visitor, capturedAt: '2026-10-17T09:00:00Z' }, { id: 'x@y.z', capturedAt: '2026-10-17T09:59:00Z' }]) {
      const d2 = db(true);
      expect(await storeCheckoutRefs(d2.client, 'user', 'order', { a7sVisitor: bad }, requestedAt), JSON.stringify(bad)).toBe(false);
      expect(d2.rpc).not.toHaveBeenCalled();
    }
    const skewedGa = db(true);
    expect(await storeCheckoutRefs(skewedGa.client, 'user', 'order', { ga: { ...ids, capturedAt: '2026-10-17T09:00:00Z' },
      a7sVisitor: { id: visitor, capturedAt: '2026-10-17T09:59:30Z' } }, requestedAt)).toBe(true);
    expect(skewedGa.rpc).toHaveBeenCalledWith('analytics_store_checkout_refs', expect.objectContaining({ p_client: null, p_a7s: visitor }));
    const forged = db(true);
    expect(await storeCheckoutRefs(forged.client, 'user', 'order', { ga: { clientId: 'a@b.c', sessionId: '1' }, a7sVisitor: 'x@y.z' },
      new Date())).toBe(false);
    expect(forged.rpc).not.toHaveBeenCalled();
    expect(await storeCheckoutRefs(db(null, { message: 'x' }).client, 'user', 'order', { ga: ids }, new Date())).toBe(false);
  });

  it('withdrawal surfaces a failure so the browser retries', async () => {
    await expect(withdrawGaConsent(db(null).client, 'user')).resolves.toBeUndefined();
    await expect(withdrawGaConsent(db(null, { message: 'x' }).client, 'user')).rejects.toThrow('ANALYTICS_WITHDRAW_UNAVAILABLE');
  });
});

describe('checkoutValue', () => {
  const read = (data: unknown, error: unknown = null) => {
    const chain = { select: () => chain, eq: vi.fn(() => chain), maybeSingle: async () => ({ data, error }) };
    return { from: vi.fn(() => chain), chain } as unknown as SupabaseClient & { chain: typeof chain };
  };
  it('reads the buyer\'s own order amount before tax, in dollars', async () => {
    const db = read({ amount_total: 4900 });
    expect(await checkoutValue(db, 'user', 'order')).toBe(49);
    expect((db as unknown as { chain: { eq: ReturnType<typeof vi.fn> } }).chain.eq).toHaveBeenCalledWith('user_id', 'user');
    expect(await checkoutValue(read(null), 'user', 'order')).toBeNull();
    expect(await checkoutValue(read(null, { message: 'x' }), 'user', 'order')).toBeNull();
  });
  it('never holds the checkout answer for a slow read: past its budget the value is null', async () => {
    vi.useFakeTimers();
    try {
      const chain = { select: () => chain, eq: () => chain, maybeSingle: () => new Promise(() => {}) };
      const slow = { from: () => chain } as unknown as SupabaseClient;
      const value = checkoutValue(slow, 'user', 'order');
      await vi.advanceTimersByTimeAsync(CHECKOUT_VALUE_BUDGET_MS);
      expect(await value).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('effectiveRequestTime', () => {
  const server = new Date('2026-10-17T10:00:00Z');
  it('counts consent from the browser capture time when it agrees with the server clock', () => {
    expect(effectiveRequestTime({ capturedAt: '2026-10-17T09:58:00Z' }, server)?.toISOString()).toBe('2026-10-17T09:58:00.000Z');
    expect(effectiveRequestTime({ capturedAt: '2026-10-17T10:00:03Z' }, server)?.toISOString()).toBe('2026-10-17T10:00:00.000Z');
    expect(effectiveRequestTime(null, server)).toBe(server);
    expect(effectiveRequestTime({ clientId: '1.1' }, server)).toBe(server);
  });
  it('refuses skewed or unreadable capture times instead of moving them forward', () => {
    for (const capturedAt of ['2026-10-17T10:05:00Z', '2026-10-17T10:00:09Z', '2026-10-17T09:30:00Z', 'later', 5]) {
      expect(effectiveRequestTime({ capturedAt }, server), String(capturedAt)).toBeNull();
    }
  });
  it('stores nothing for a skewed capture', async () => {
    for (const capturedAt of ['2026-10-17T10:30:00Z', '2026-10-17T08:00:00Z']) {
      const d = db(true);
      expect(await storeCheckoutRefs(d.client, 'user', 'order', { ga: { ...ids, capturedAt },
        a7sVisitor: { id: '0123456789abcdef0123456789abcdef', capturedAt } }, server)).toBe(false);
      expect(d.rpc).not.toHaveBeenCalled();
    }
  });
});
