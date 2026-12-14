/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { logger } from '../../lib/logger';
import { centsToMajor } from '../payments/purchaseFacts';
import { takeCheckoutRefs } from './gaPurchase';

/**
 * ANALYTICS-A7S (Owner 2026-12-14, replaces pvuv.ai's server events): a delivered payment is reported to A7s from the
 * server (`POST https://a7s.ai/api/collect`, https://a7s.ai/docs/revenue.md) as `payment` or `renewal`, with the
 * provider's payment id as `order_id` (A7s ignores a repeat of the same kind and id, so a replayed webhook counts once),
 * the pre-tax amount in USD and, when the browser had statistics consent at checkout, its A7s visitor id (kept beside the
 * order by analytics_store_checkout_refs, migration 0569). Never an email, a name or an account id.
 * Statistics only: queued after the response, never awaited by payment code, never throws, never retried; time-boxed.
 * Off without `A7S_SECRET_KEY` (server environment only; never logged).
 */
const COLLECT_URL = 'https://a7s.ai/api/collect';
const VISITOR = /^[a-f0-9]{32}$/;
const TIMEOUT_MS = 5000;
/** The whole statistics task (database reads and the send) is cut off after this long. */
export const STATS_TASK_LIMIT_MS = 5000;

export function a7sSecretKey(env: Record<string, string | undefined> = process.env): string | null {
  const key = env.A7S_SECRET_KEY?.trim() ?? '';
  return key.length >= 8 ? key : null;
}

/** A browser-supplied visitor id in A7s's format, or null (anything else is dropped, never refusing the checkout). */
export function parseA7sVisitor(value: unknown): string | null {
  return typeof value === 'string' && VISITOR.test(value) ? value : null;
}

type Scheduler = (task: () => Promise<unknown>) => void;
let registered: Scheduler | null = null;

/** The web app registers Next's `after` here, so payment code can queue statistics without ever awaiting them. */
export function registerStatsScheduler(scheduler: Scheduler | null): void {
  registered = scheduler;
}

/**
 * Queues `task` and returns at once; a slow database or a slow A7s can never delay a payment or a webhook receipt. It runs
 * after the response when a scheduler exists (the caller's, or the registered one), else detached; errors are logged.
 */
export function dispatchStats(task: () => Promise<unknown>, scheduleAfter?: Scheduler): void {
  if (!a7sSecretKey()) return;
  const safe = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        task(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('A7S_TASK_TIMEOUT')), STATS_TASK_LIMIT_MS); }),
      ]);
    } catch (error) {
      logger.warn('system', 'a7s_event_failed', { reason: error instanceof Error ? error.message.slice(0, 40) : 'unknown' });
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  const scheduler = scheduleAfter ?? registered;
  if (scheduler) {
    try { scheduler(safe); return; } catch { /* not inside a request: run detached */ }
  }
  void safe();
}

export type PaymentOrder = { id: string; amount_total: number | null; method_transition?: string | null };

export type A7sPayment = { kind: 'payment' | 'renewal'; order_id: string; amount: number; currency: 'USD'; visitor?: string; t: number };

/** The collect event for a delivered payment, or null when its amount is unreadable. */
export function a7sPaymentEvent(order: PaymentOrder, paymentId: string, visitor: string | null, now = Date.now()): A7sPayment | null {
  if (typeof order.amount_total !== 'number' || !paymentId) return null;
  const renewal = order.method_transition === 'founder_renewal' || order.method_transition === 'wallet_renewal';
  return {
    kind: renewal ? 'renewal' : 'payment', order_id: paymentId.slice(0, 256),
    amount: Number(centsToMajor(order.amount_total)), currency: 'USD', ...(visitor ? { visitor } : {}), t: Math.floor(now / 1000),
  };
}

type SendDeps = { fetch?: typeof fetch; env?: Record<string, string | undefined> };

/** Sends one payment event. Never throws; true only when A7s accepted the request. */
export async function sendA7sPayment(event: A7sPayment, deps: SendDeps = {}): Promise<boolean> {
  try {
    const key = a7sSecretKey(deps.env);
    if (!key) return false;
    const response = await (deps.fetch ?? fetch)(COLLECT_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: [event] }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`A7S_HTTP_${response.status}`);
    return true;
  } catch (error) {
    logger.warn('system', 'a7s_event_failed', { reason: error instanceof Error ? error.message.slice(0, 40) : 'unknown' });
    return false;
  }
}

/** A payment whose checkout refs were already taken (the Stripe path takes them once for GA and A7s). Queued; never throws. */
export function reportA7sPayment(order: PaymentOrder, paymentId: string, visitor: string | null): void {
  dispatchStats(async () => {
    const event = a7sPaymentEvent(order, paymentId, visitor);
    if (event) await sendA7sPayment(event);
  });
}

/** An automatic renewal (Stripe card subscription_cycle invoice, Waffo period > 1): no checkout, so no visitor id. */
export function reportA7sRenewal(paymentId: string, amountCents: number): void {
  dispatchStats(async () => {
    if (!paymentId || !Number.isFinite(amountCents)) return;
    await sendA7sPayment({ kind: 'renewal', order_id: paymentId.slice(0, 256), amount: Number(centsToMajor(amountCents)),
      currency: 'USD', t: Math.floor(Date.now() / 1000) });
  });
}

/** A delivered payment where nothing took the refs yet (Waffo): loads the order when not given, takes the refs, reports. */
export function reportA7sDelivery(db: SupabaseClient, orderId: string, paymentId: string, order?: PaymentOrder): void {
  dispatchStats(async () => {
    let row = order ?? null;
    if (!row) {
      const read = await db.from('payment_orders').select('id,amount_total,method_transition').eq('id', orderId).maybeSingle();
      if (read.error || !read.data) return;
      row = read.data as PaymentOrder;
    }
    const refs = await takeCheckoutRefs(db, orderId);
    const event = a7sPaymentEvent(row, paymentId, refs.a7sVisitor);
    if (event) await sendA7sPayment(event);
  });
}
