/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { a7sPaymentEvent, dispatchStats, parseA7sVisitor, registerStatsScheduler, reportA7sDelivery, reportA7sPayment,
  reportA7sRenewal, sendA7sPayment } from './a7s';

const env = { A7S_SECRET_KEY: 'a7s_sk_test_value' };
const visitor = '0123456789abcdef0123456789abcdef';
const order = { id: '00000000-0000-4000-8000-0000000000aa', amount_total: 1799, method_transition: null };

afterEach(() => { registerStatsScheduler(null); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('A7s payment events (ANALYTICS-A7S)', () => {
  it('builds payment or renewal with the payment id, pre-tax USD amount and the visitor when known', () => {
    expect(a7sPaymentEvent(order, 'pi_1', visitor, 1_700_000_000_000))
      .toEqual({ kind: 'payment', order_id: 'pi_1', amount: 17.99, currency: 'USD', visitor, t: 1_700_000_000 });
    expect(a7sPaymentEvent({ ...order, method_transition: 'wallet_renewal' }, 'pi_2', null, 0))
      .toEqual({ kind: 'renewal', order_id: 'pi_2', amount: 17.99, currency: 'USD', t: 0 });
    expect(a7sPaymentEvent({ ...order, amount_total: null }, 'pi_1', null)).toBeNull();
    expect(a7sPaymentEvent(order, '', null)).toBeNull();
  });

  it('accepts only A7s visitor ids', () => {
    expect(parseA7sVisitor(visitor)).toBe(visitor);
    for (const bad of [null, 1, 'user@example.com', visitor.toUpperCase(), `${visitor}0`]) expect(parseA7sVisitor(bad)).toBeNull();
  });

  it('sends to /api/collect with the server key, and never throws', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, status: 202 });
    const event = a7sPaymentEvent(order, 'pi_1', visitor)!;
    expect(await sendA7sPayment(event, { fetch, env })).toBe(true);
    expect(fetch).toHaveBeenCalledWith('https://a7s.ai/api/collect', expect.objectContaining({ method: 'POST',
      headers: { Authorization: 'Bearer a7s_sk_test_value', 'Content-Type': 'application/json' } }));
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ events: [event] });
    expect(await sendA7sPayment(event, { fetch, env: {} })).toBe(false);
    expect(await sendA7sPayment(event, { fetch: vi.fn().mockRejectedValue(new Error('net')), env })).toBe(false);
    expect(await sendA7sPayment(event, { fetch: vi.fn().mockResolvedValue({ ok: false, status: 401 }), env })).toBe(false);
  });

  it('queues the report for after the response and does nothing without the key', async () => {
    const queued: (() => Promise<unknown>)[] = [];
    registerStatsScheduler(task => { queued.push(task); });
    reportA7sPayment(order, 'pi_1', visitor);
    expect(queued).toHaveLength(0);
    vi.stubEnv('A7S_SECRET_KEY', env.A7S_SECRET_KEY);
    const fetch = vi.fn().mockResolvedValue({ ok: true, status: 202 });
    vi.stubGlobal('fetch', fetch);
    reportA7sPayment(order, 'pi_1', visitor);
    expect(queued).toHaveLength(1);
    expect(fetch).not.toHaveBeenCalled();
    await queued[0]();
    expect(JSON.parse(fetch.mock.calls[0][1].body).events[0]).toMatchObject({ kind: 'payment', order_id: 'pi_1', visitor });
  });

  it('Waffo delivery reads the order, takes its refs, and swallows a failing task', async () => {
    vi.stubEnv('A7S_SECRET_KEY', env.A7S_SECRET_KEY);
    const fetch = vi.fn().mockResolvedValue({ ok: true, status: 202 });
    vi.stubGlobal('fetch', fetch);
    const queued: (() => Promise<unknown>)[] = [];
    registerStatsScheduler(task => { queued.push(task); });
    const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: order, error: null }) };
    const rpc = vi.fn().mockResolvedValue({ data: { clientId: null, sessionId: null, a7sVisitor: visitor }, error: null });
    reportA7sDelivery({ from: () => chain, rpc } as unknown as SupabaseClient, order.id, 'PAY_1');
    await queued[0]();
    expect(rpc).toHaveBeenCalledWith('analytics_take_checkout_ids', { p_order: order.id });
    expect(JSON.parse(fetch.mock.calls[0][1].body).events[0]).toMatchObject({ order_id: 'PAY_1', visitor, amount: 17.99 });
    dispatchStats(async () => { throw new Error('boom'); });
    await expect(queued[1]()).resolves.toBeUndefined();
  });

  it('reports an automatic renewal by its payment id, without a visitor', async () => {
    vi.stubEnv('A7S_SECRET_KEY', env.A7S_SECRET_KEY);
    const fetch = vi.fn().mockResolvedValue({ ok: true, status: 202 });
    vi.stubGlobal('fetch', fetch);
    const queued: (() => Promise<unknown>)[] = [];
    registerStatsScheduler(task => { queued.push(task); });
    reportA7sRenewal('in_1', 6900);
    expect(fetch).not.toHaveBeenCalled();
    await queued[0]();
    const event = JSON.parse(fetch.mock.calls[0][1].body).events[0];
    expect(event).toMatchObject({ kind: 'renewal', order_id: 'in_1', amount: 69, currency: 'USD' });
    expect(event.visitor).toBeUndefined();
    reportA7sRenewal('in_2', Number.NaN);
    await queued[1]();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
