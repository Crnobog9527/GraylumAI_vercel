/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { createSafeServiceUnavailableError } from '../../lib/publicError';
import { projectOrderPayment, type PaymentOrderBillingRow } from './orderProjection';
import { normalizePaymentOrderStatus } from '../paymentOrderStatus';
import { adminUserSearchFilter } from '../adminUserAccess';

type Documents = { documentStatus?: 'unknown'; invoiceNumber: string | null; invoicePdfUrl: string | null;
  hostedInvoiceUrl: string | null; receiptUrl: string | null };
/** Who placed an order, as the admin order list shows it. Read from profiles with the admin list columns only. */
const orderUser = z.object({ id: z.string(), nickname: z.string().nullable(), email: z.string().nullable(), phone: z.string().nullable() });
export type AdminOrderUser = z.infer<typeof orderUser>;
/** What the admin order list may be asked for: a page, and optionally one account or a typed search. */
export const adminOrdersInput = z.object({
  offset: z.number().int().min(0).max(100000).default(0), limit: z.number().int().min(1).max(50).default(20),
  userId: z.string().uuid().optional(), search: z.string().trim().max(64).optional(),
}).default({ offset: 0, limit: 20 });
type Db = Pick<SupabaseClient, 'from'>;
const USER_COLUMNS = 'id, nickname, email, phone';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A search may match many accounts; the order list then covers the first of them, newest accounts first. */
export const ADMIN_ORDER_SEARCH_USER_LIMIT = 50;
const unavailable = (error: unknown) => createSafeServiceUnavailableError(error, '订单暂时无法读取，请稍后重试');

async function readUsers(db: Db, ids: string[]): Promise<Map<string, AdminOrderUser>> {
  if (!ids.length) return new Map();
  const result = await db.from('profiles').select(USER_COLUMNS).in('id', ids);
  if (result.error) throw unavailable(result.error);
  // A row that is not an account as expected is left out: its orders then show with no one named, never with a wrong name.
  const users = (result.data ?? []).flatMap(row => { const parsed = orderUser.safeParse(row); return parsed.success ? [parsed.data] : []; });
  return new Map(users.map(user => [user.id, user]));
}

/** The accounts a typed search means: by email, nickname or phone, as on the users page. */
async function searchUserIds(db: Db, search: string): Promise<string[]> {
  const result = await db.from('profiles').select('id').or(adminUserSearchFilter(search))
    .order('created_at', { ascending: false }).limit(ADMIN_ORDER_SEARCH_USER_LIMIT);
  if (result.error) throw unavailable(result.error);
  return ((result.data ?? []) as Array<{ id: string }>).map(row => row.id);
}

/**
 * Orders of every account, newest first, each with who placed it. `userId` narrows to one account (the link from the user
 * detail). `search` is an order number or an account number when it is a UUID, otherwise the account's email, nickname or phone.
 */
export async function listAdminPaymentOrders(db: Db,
  input: { offset: number; limit: number; userId?: string; search?: string },
  loadDocument: (order: PaymentOrderBillingRow) => Promise<Documents>) {
  const search = input.search?.trim() ?? '';
  const byNumber = UUID.test(search);
  // A text search is resolved to accounts first: when it means no account, no order is read at all.
  const searchedUsers = search && !byNumber ? await searchUserIds(db, search) : null;
  if (searchedUsers && !searchedUsers.length) return { items: [], total: 0 };
  let query = db.from('payment_orders').select([
    'id,user_id,item_id,item_type,billing_cycle,amount_total,currency,status,payment_status,created_at,fulfilled_at',
    'payment_channel,payment_mode,merchant_namespace,price_ref_id,subscription_id,payment_amount_facts,metadata',
  ].join(','), { count: 'exact' });
  if (input.userId) query = query.eq('user_id', input.userId);
  if (byNumber) query = query.or(`id.eq.${search.toLowerCase()},user_id.eq.${search.toLowerCase()}`);
  if (searchedUsers) query = query.in('user_id', searchedUsers);
  const result = await query.order('created_at', { ascending: false }).order('id')
    .range(input.offset, input.offset + input.limit - 1);
  if (result.error) throw unavailable(result.error);
  const orders = (result.data ?? []) as unknown as Array<PaymentOrderBillingRow & { user_id?: string | null }>;
  const users = await readUsers(db, [...new Set(orders.map(order => order.user_id).filter((id): id is string => !!id))]);
  const items = await Promise.all(orders.map(async order => {
    const documents = await loadDocument(order);
    return { id: order.id, itemType: order.item_type, billingCycle: order.billing_cycle,
      status: normalizePaymentOrderStatus(order.status), paymentStatus: order.payment_status,
      amountMinor: order.amount_total, currency: order.currency,
      createdAt: order.created_at, fulfilledAt: order.fulfilled_at,
      // An order whose account can no longer be read still shows, with no one named.
      user: (order.user_id ? users.get(order.user_id) : undefined) ?? null,
      ...projectOrderPayment(order, documents), ...documents };
  }));
  return { items, total: result.count ?? 0 };
}
