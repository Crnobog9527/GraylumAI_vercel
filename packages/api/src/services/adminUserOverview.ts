/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// What the admin user detail shows next to the profile: the current subscription and the latest orders, ledger rows and
// tickets of one account. Read-only, explicit columns (service_role column grants), a fixed small number of rows each.
import type { SupabaseClient } from '@supabase/supabase-js';
import { ADMIN_TRANSACTION_COLUMNS } from './adminUserAccess';
import { normalizePaymentOrderStatus } from './paymentOrderStatus';

type Db = Pick<SupabaseClient, 'from'>;

export const ADMIN_USER_OVERVIEW_LIMITS = { orders: 5, transactions: 10, tickets: 5 } as const;

const SUBSCRIPTION_COLUMNS =
  'id, membership_plan_id, billing_cycle, status, cancel_at_period_end, current_period_end, payment_channel, updated_at';
const ORDER_COLUMNS = 'id, item_type, billing_cycle, amount_total, currency, status, payment_status, created_at, fulfilled_at';
const TICKET_COLUMNS = 'id, title, category, status, created_at';

type SubscriptionRow = {
  id: string; membership_plan_id: string | null; billing_cycle: string | null; status: string | null;
  // TEXT in the database ('true' / 'false', migration 0012), not a boolean.
  cancel_at_period_end: string | boolean | null; current_period_end: string | null; payment_channel: string | null;
};
type OrderRow = {
  id: string; item_type: string | null; billing_cycle: string | null; amount_total: number | null; currency: string | null;
  status: string | null; payment_status: string | null; created_at: string; fulfilled_at: string | null;
};

function failed(error: unknown): never {
  throw error instanceof Error ? error : new Error('ADMIN_USER_OVERVIEW_READ_FAILED', { cause: error });
}

export async function readAdminUserOverview(db: Db, userId: string) {
  const [subscriptions, orders, transactions, tickets] = await Promise.all([
    db.from('user_subscriptions').select(SUBSCRIPTION_COLUMNS).eq('user_id', userId)
      .order('updated_at', { ascending: false }).limit(1),
    db.from('payment_orders').select(ORDER_COLUMNS, { count: 'exact' }).eq('user_id', userId)
      .order('created_at', { ascending: false }).limit(ADMIN_USER_OVERVIEW_LIMITS.orders),
    db.from('credit_transactions').select(ADMIN_TRANSACTION_COLUMNS).eq('user_id', userId)
      .order('created_at', { ascending: false }).limit(ADMIN_USER_OVERVIEW_LIMITS.transactions),
    db.from('tickets').select(TICKET_COLUMNS).eq('user_id', userId).eq('is_deleted', false)
      .order('created_at', { ascending: false }).limit(ADMIN_USER_OVERVIEW_LIMITS.tickets),
  ]);
  for (const result of [subscriptions, orders, transactions, tickets]) if (result.error) failed(result.error);

  const latest = ((subscriptions.data ?? []) as unknown as SubscriptionRow[])[0] ?? null;
  let plan: { name: string | null; level: string | null } | null = null;
  if (latest?.membership_plan_id) {
    const plans = await db.from('membership_plans').select('id, name, level').eq('id', latest.membership_plan_id).limit(1);
    if (plans.error) failed(plans.error);
    plan = ((plans.data ?? []) as { name: string | null; level: string | null }[])[0] ?? null;
  }

  return {
    subscription: latest ? {
      planName: plan?.name ?? null,
      level: plan?.level ?? null,
      billingCycle: latest.billing_cycle,
      status: latest.status,
      cancelAtPeriodEnd: latest.cancel_at_period_end === 'true' || latest.cancel_at_period_end === true,
      currentPeriodEnd: latest.current_period_end,
      paymentChannel: latest.payment_channel,
    } : null,
    orders: ((orders.data ?? []) as unknown as OrderRow[]).map(order => ({
      id: order.id, itemType: order.item_type, billingCycle: order.billing_cycle,
      amountMinor: order.amount_total, currency: order.currency,
      status: normalizePaymentOrderStatus(order.status), paymentStatus: order.payment_status,
      createdAt: order.created_at, fulfilledAt: order.fulfilled_at,
    })),
    ordersTotal: orders.count ?? (orders.data ?? []).length,
    transactions: transactions.data ?? [],
    tickets: tickets.data ?? [],
  };
}
