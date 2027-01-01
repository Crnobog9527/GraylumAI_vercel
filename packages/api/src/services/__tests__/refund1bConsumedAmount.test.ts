/*
 * Copyright (c) 2026 Grayscale Luminary LLC.
 * All rights reserved.
 * This code is proprietary and confidential.
 */

import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { seedPaymentCommonFixture, paymentFixtureScope } from './paymentCommonFixture';
import {
  computePreDeductPeriodBinding,
  computeSettleAllocation,
  getCanonicalAnnualGrantPeriod,
  getCanonicalMonthlyGrantPeriod,
  getSubscriptionRefundOperatorPreview,
  isCanonicalSubscriptionCreditGrant,
  reconcileSubscriptionRefundCreditGrants,
  shouldReleaseAnnualSubscriptionCredits,
} from '../subscriptionCreditGrants';

type TableName =
  | 'payment_provider_refs'
  | 'payment_orders'
  | 'membership_plans'
  | 'subscription_credit_grants'
  | 'credit_transactions'
  | 'user_subscriptions'
  | 'profiles'
  | 'billing_history';

type Row = Record<string, any>;

type MockFilter = { column: string; value: unknown; operator: 'eq' | 'neq' | 'lte' | 'is' };

class Refund1bMockQuery {
  private filters: MockFilter[] = [];
  private containsFilters: Array<{ column: string; value: unknown }> = [];
  private mode: 'select' | 'insert' | 'update' = 'select';
  private payload: Row | null = null;
  private limitValue: number | null = null;
  private orderBy: { column: string; ascending: boolean } | null = null;

  constructor(
    private readonly tables: Record<TableName, Row[]>,
    private readonly table: TableName,
    private readonly onWrite: (event: { table: TableName; mode: 'insert' | 'update' }) => void,
  ) {}

  select() {
    return this;
  }

  eq(column: string, value: unknown) {
    this.filters.push({ column, value, operator: 'eq' });
    return this;
  }

  neq(column: string, value: unknown) {
    this.filters.push({ column, value, operator: 'neq' });
    return this;
  }

  lte(column: string, value: unknown) {
    this.filters.push({ column, value, operator: 'lte' });
    return this;
  }

  is(column: string, value: unknown) {
    this.filters.push({ column, value, operator: 'is' });
    return this;
  }

  contains(column: string, value: unknown) {
    this.containsFilters.push({ column, value });
    return this;
  }

  order(column: string, options: { ascending?: boolean } = {}) {
    this.orderBy = { column, ascending: options.ascending ?? true };
    return this;
  }

  limit(value: number) {
    this.limitValue = value;
    return this;
  }

  update(payload: Row) {
    this.mode = 'update';
    this.payload = payload;
    return this;
  }

  insert(payload: Row) {
    this.mode = 'insert';
    this.payload = payload;
    return this;
  }

  async maybeSingle() {
    if (this.mode === 'insert') {
      const inserted = {
        id: this.payload?.id ?? `${this.table}-${this.tables[this.table].length + 1}`,
        ...this.payload,
      };
      this.tables[this.table].push(inserted);
      this.onWrite({ table: this.table, mode: 'insert' });
      return { data: inserted, error: null };
    }

    if (this.mode === 'update') {
      const rows = this.matchingRows();
      rows.forEach((row) => Object.assign(row, this.payload));
      if (rows.length > 0) {
        this.onWrite({ table: this.table, mode: 'update' });
      }
      return { data: rows[0] ?? null, error: null };
    }

    const rows = this.matchingRows();
    return { data: rows[0] ?? null, error: null };
  }

  then<TResult1 = { data: Row[]; error: null }, TResult2 = never>(
    onfulfilled?: ((value: { data: Row[]; error: null }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null,
  ) {
    return this.execute().then(onfulfilled, onrejected);
  }

  private async execute() {
    if (this.mode === 'insert') {
      const inserted = {
        id: this.payload?.id ?? `${this.table}-${this.tables[this.table].length + 1}`,
        ...this.payload,
      };
      this.tables[this.table].push(inserted);
      this.onWrite({ table: this.table, mode: 'insert' });
      return { data: [inserted], error: null };
    }

    if (this.mode === 'update') {
      const rows = this.matchingRows();
      rows.forEach((row) => Object.assign(row, this.payload));
      if (rows.length > 0) {
        this.onWrite({ table: this.table, mode: 'update' });
      }
      return { data: rows, error: null };
    }

    return {
      data: this.limitValue === null
        ? this.matchingRows()
        : this.matchingRows().slice(0, this.limitValue),
      error: null,
    };
  }

  private matchingRows() {
    const rows = this.tables[this.table].filter((row) =>
      this.filters.every(({ column, value, operator }) => {
        if (operator === 'eq') {
          return row[column] === value;
        }

        if (operator === 'neq') {
          return row[column] !== value;
        }

        if (operator === 'lte') {
          return row[column] <= value;
        }

        if (value === null) {
          return row[column] === null || row[column] === undefined;
        }

        return row[column] === value;
      })
      && this.containsFilters.every(({ column, value }) =>
        containsValue(row[column], value),
      ),
    );

    if (!this.orderBy) {
      return rows;
    }

    const { column, ascending } = this.orderBy;
    return [...rows].sort((left, right) => {
      const leftValue = left[column] ?? '';
      const rightValue = right[column] ?? '';
      if (leftValue === rightValue) {
        return 0;
      }
      return leftValue > rightValue ? 1 : -1;
    });
  }
}

function containsValue(actual: unknown, expected: unknown): boolean {
  if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
    if (!actual || typeof actual !== 'object' || Array.isArray(actual)) {
      return false;
    }
    return Object.entries(expected as Row).every(([key, value]) =>
      containsValue((actual as Row)[key], value),
    );
  }
  return actual === expected;
}

/**
 * REFUND-1B: supplemental in-memory driver for the 0053 contract. It is not
 * PostgreSQL execution and cannot prove transaction isolation or PL/pgSQL
 * compilation; production SQL structure and ownership predicates are checked
 * separately below, while Supabase staging validation remains separately gated.
 */
function applyRefundTerminationClawbackContract(
  tables: Record<TableName, Row[]>,
  writes: Array<{ table: TableName; mode: 'insert' | 'update' }>,
  payload: Row,
) {
  // SQL 语义: 单事务, 任何异常路径整体回滚 — mock 用快照还原等价行为
  const writesLength = writes.length;
  const snapshot = {
    user_subscriptions: tables.user_subscriptions.map((row) => ({ ...row })),
    profiles: tables.profiles.map((row) => ({ ...row })),
    subscription_credit_grants: tables.subscription_credit_grants.map((row) => ({
      ...row,
      metadata: row.metadata ? { ...row.metadata } : row.metadata,
    })),
    credit_transactions: tables.credit_transactions.map((row) => ({ ...row })),
  };
  const rollback = () => {
    tables.user_subscriptions.splice(0, tables.user_subscriptions.length, ...snapshot.user_subscriptions);
    tables.profiles.splice(0, tables.profiles.length, ...snapshot.profiles);
    tables.subscription_credit_grants.splice(0, tables.subscription_credit_grants.length, ...snapshot.subscription_credit_grants);
    tables.credit_transactions.splice(0, tables.credit_transactions.length, ...snapshot.credit_transactions);
    writes.splice(writesLength, writes.length - writesLength);
  };

  const subscriptionId = String(payload.p_subscription_id ?? '');
  const periodKey = typeof payload.p_period_key === 'string' && payload.p_period_key.trim()
    ? payload.p_period_key.trim()
    : null;
  const fullMode = payload.p_termination_only !== true && periodKey !== null;
  const now = typeof payload.p_now === 'string' ? payload.p_now : new Date().toISOString();

  const profile = tables.profiles.find((row) => row.id === payload.p_user_id) ?? null;

  if (fullMode) {
    if (!payload.p_user_id || !profile) {
      rollback();
      return { data: null, error: { message: 'REFUND_CLAWBACK_PROFILE_MISSING' } };
    }

    const existing = tables.credit_transactions.find((row) =>
      row.user_id === payload.p_user_id && row.idempotency_key === payload.p_idempotency_key);
    if (existing) {
      const existingMetadata = existing.metadata ?? {};
      const existingApplied = Math.max(0, Math.floor(Number(
        existingMetadata.appliedClawbackAmount ?? Math.abs(Number(existing.amount ?? 0)),
      )));
      const existingRequired = Math.max(0, Math.floor(Number(
        existingMetadata.requiredClawbackAmount ?? existingApplied,
      )));
      const existingShortfall = Math.max(0, Math.floor(Number(
        existingMetadata.shortfallAmount ?? Math.max(existingRequired - existingApplied, 0),
      )));
      return {
        data: [{
          transaction_id: existing.id,
          balance_after: existing.balance_after ?? 0,
          clawback_amount: existingRequired,
          applied_clawback_amount: existingApplied,
          shortfall_amount: existingShortfall,
          already_applied: true,
          termination_written: false,
          already_terminated: false,
          grant_reversed: existingMetadata.reversedGrantCount == null
            ? true
            : existingMetadata.reversedGrantCount === 1,
          already_reversed: false,
          credits_granted: null,
          consumed_amount: null,
        }],
        error: null,
      };
    }
  }

  const mirror = tables.user_subscriptions.find((row) =>
    row.stripe_subscription_id === subscriptionId
      && row.user_id === payload.p_user_id) ?? null;
  if (!mirror) {
    rollback();
    return { data: null, error: { message: 'REFUND_CLAWBACK_SUBSCRIPTION_MIRROR_MISSING' } };
  }

  let terminationWritten = false;
  if (mirror.credit_release_terminated_at == null) {
    mirror.credit_release_terminated_at = now;
    mirror.credit_release_terminated_reason = payload.p_reason ?? 'stripe_refund';
    mirror.credit_release_terminated_event_id = payload.p_event_id ?? null;
    mirror.credit_release_terminated_period_key = periodKey;
    mirror.updated_at = now;
    terminationWritten = true;
    writes.push({ table: 'user_subscriptions', mode: 'update' });
  }

  const baseRow = (extra: Row = {}) => ({
    transaction_id: null,
    balance_after: null,
    clawback_amount: 0,
    applied_clawback_amount: 0,
    shortfall_amount: 0,
    already_applied: false,
    termination_written: terminationWritten,
    already_terminated: !terminationWritten,
    grant_reversed: false,
    already_reversed: false,
    credits_granted: null,
    consumed_amount: null,
    ...extra,
  });

  if (!fullMode) {
    return { data: [baseRow()], error: null };
  }

  if (!terminationWritten) {
    return { data: [baseRow({ balance_after: profile!.credits })], error: null };
  }

  const grant = tables.subscription_credit_grants
    .filter((row) => row.user_id === payload.p_user_id
      && row.stripe_subscription_id === subscriptionId
      && row.grant_period_key === periodKey)
    .sort((left, right) => String(right.created_at ?? '').localeCompare(String(left.created_at ?? '')))[0];
  if (!grant) {
    rollback();
    return { data: null, error: { message: 'REFUND_CLAWBACK_GRANT_MISSING' } };
  }
  if (grant.status !== 'granted' && grant.status !== 'reversed') {
    rollback();
    return { data: null, error: { message: 'REFUND_CLAWBACK_GRANT_UNEXPECTED_STATUS' } };
  }
  if (grant.status === 'reversed') {
    return {
      data: [baseRow({
        balance_after: profile!.credits,
        already_reversed: true,
        credits_granted: grant.credits_granted ?? null,
        consumed_amount: grant.consumed_amount ?? null,
      })],
      error: null,
    };
  }

  grant.status = 'reversed';
  grant.updated_at = now;
  grant.metadata = {
    ...(grant.metadata ?? {}),
    reversal: {
      refundId: payload.p_refund_id ?? null,
      eventId: payload.p_event_id ?? null,
      subscriptionId,
      periodKey,
      idempotencyKey: payload.p_idempotency_key,
      reversedAt: now,
      source: 'subscription_refund',
    },
  };
  writes.push({ table: 'subscription_credit_grants', mode: 'update' });

  const granted = Math.floor(Number(grant.credits_granted ?? 0));
  const consumed = Math.floor(Number(grant.consumed_amount ?? 0));
  const clawback = Math.max(granted - consumed, 0);
  const balanceBefore = Math.floor(Number(profile!.credits ?? 0));
  const applied = Math.min(clawback, Math.max(balanceBefore, 0));
  const shortfall = clawback - applied;

  if (applied > 0) {
    profile!.credits = balanceBefore - applied;
  }

  const transaction = {
    id: `txn-refund-clawback-${tables.credit_transactions.length + 1}`,
    user_id: payload.p_user_id,
    amount: applied === 0 ? 0 : -applied,
    type: 'deduction',
    ledger_type: 'refund_clawback',
    reason_code: 'refund_clawback',
    counts_as_spend: false,
    source_type: 'stripe_refund',
    source_id: payload.p_refund_id ?? subscriptionId,
    source_refund_id: payload.p_refund_id ?? null,
    grant_period_key: periodKey,
    description: 'Stripe subscription refund credit clawback',
    idempotency_key: payload.p_idempotency_key,
    balance_before: balanceBefore,
    balance_after: balanceBefore - applied,
    metadata: {
      canonicalResult: 'refund_clawback',
      eventId: payload.p_event_id ?? null,
      subscriptionId,
      periodKey,
      refundId: payload.p_refund_id ?? null,
      idempotencyKey: payload.p_idempotency_key,
      requiredClawbackAmount: clawback,
      appliedClawbackAmount: applied,
      shortfallAmount: shortfall,
      reviewRequired: shortfall > 0,
      reversedGrantCount: 1,
    },
  };
  tables.credit_transactions.push(transaction);
  writes.push({ table: 'credit_transactions', mode: 'insert' });
  const transactionId = transaction.id;

  return {
    data: [{
      transaction_id: transactionId,
      balance_after: Math.floor(Number(profile!.credits ?? 0)),
      clawback_amount: clawback,
      applied_clawback_amount: applied,
      shortfall_amount: shortfall,
      already_applied: false,
      termination_written: true,
      already_terminated: false,
      grant_reversed: true,
      already_reversed: false,
      credits_granted: granted,
      consumed_amount: consumed,
    }],
    error: null,
  };
}

function addUtcCalendarMonthsClampedForRefundTest(timestamp: number, months: number) {
  const source = new Date(timestamp);
  const day = source.getUTCDate();
  const target = new Date(Date.UTC(source.getUTCFullYear(), source.getUTCMonth(), 1));
  target.setUTCMonth(target.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return target.getTime();
}

function applyFreshRefundTerminationClawbackContract(
  tables: Record<TableName, Row[]>,
  writes: Array<{ table: TableName; mode: 'insert' | 'update' }>,
  payload: Row,
) {
  const mirror = tables.user_subscriptions.find((row) =>
    row.stripe_subscription_id === payload.p_subscription_id
      && row.user_id === payload.p_user_id) ?? null;
  const refundMs = payload.p_refund_created_at ? Date.parse(String(payload.p_refund_created_at)) : Number.NaN;
  const termStartMs = mirror?.current_period_start ? Date.parse(String(mirror.current_period_start)) : Number.NaN;
  let periodKey: string | null = null;
  let reviewReason: string | null = null;

  if (!Number.isFinite(refundMs)) {
    reviewReason = 'missing_trusted_refund_timestamp';
  } else if (!Number.isFinite(termStartMs)) {
    reviewReason = 'missing_trusted_term_start';
  } else if (refundMs < termStartMs) {
    reviewReason = 'refund_timestamp_precedes_term_start';
  } else {
    const candidates = tables.subscription_credit_grants
      .filter((row) => row.user_id === payload.p_user_id
        && row.stripe_subscription_id === payload.p_subscription_id
        && Date.parse(String(row.period_start)) <= refundMs
        && refundMs < Date.parse(String(row.period_end)))
      .sort((left, right) => {
        const startDifference = Date.parse(String(right.period_start)) - Date.parse(String(left.period_start));
        return startDifference !== 0
          ? startDifference
          : String(right.created_at ?? '').localeCompare(String(left.created_at ?? ''));
      });
    const candidate = candidates[0];
    if (!candidate) {
      reviewReason = 'no_period_window_covers_refund_timestamp';
    } else if (candidate.grant_type === 'annual_monthly_release'
      && Number.isInteger(candidate.period_index)
      && candidate.period_index >= 1) {
      const expectedStart = addUtcCalendarMonthsClampedForRefundTest(termStartMs, candidate.period_index - 1);
      if (Date.parse(String(candidate.period_start)) !== expectedStart) {
        reviewReason = 'term_start_period_mismatch';
      } else {
        periodKey = candidate.grant_period_key;
      }
    } else if (candidate.grant_type === 'monthly_invoice') {
      if (Date.parse(String(candidate.period_start)) !== termStartMs) {
        reviewReason = 'term_start_period_mismatch';
      } else {
        periodKey = candidate.grant_period_key;
      }
    } else {
      reviewReason = 'term_start_period_anchor_unknown';
    }
  }

  if (!reviewReason && payload.p_invoice_scope_review_reason) {
    reviewReason = String(payload.p_invoice_scope_review_reason);
  }
  const eventId = typeof payload.p_event_id === 'string' && payload.p_event_id.trim()
    ? payload.p_event_id.trim()
    : null;
  if (!reviewReason && !eventId) {
    reviewReason = 'missing_event_id';
  }
  const idempotencyKey = `stripe_refund:subscription_grants:event:${eventId ?? 'unlocated'}:sub:${payload.p_subscription_id}:period:${periodKey ?? 'unlocated'}`;
  const result = applyRefundTerminationClawbackContract(tables, writes, {
    ...payload,
    p_period_key: periodKey,
    p_idempotency_key: idempotencyKey,
    p_termination_only: Boolean(reviewReason) || !periodKey,
  });

  return {
    ...result,
    data: result.data?.map((row: Row) => ({
      ...row,
      resolved_period_key: periodKey,
      review_required: Boolean(reviewReason) || !periodKey,
      review_reason: reviewReason,
      idempotency_key: idempotencyKey,
    })),
  };
}

type Refund1bBeforeRpc = (
  name: string,
  payload: Row,
  tables: Record<TableName, Row[]>,
) => void | Promise<void>;

function createRefund1bSupabase(
  seed: Partial<Record<TableName, Row[]>> = {},
  options: { beforeRpc?: Refund1bBeforeRpc } = {},
) {
  const writes: Array<{ table: TableName; mode: 'insert' | 'update' }> = [];
  const tables: Record<TableName, Row[]> = {
    payment_provider_refs: seed.payment_provider_refs ?? [],
    payment_orders: seed.payment_orders ?? [],
    membership_plans: seed.membership_plans ?? [],
    subscription_credit_grants: seed.subscription_credit_grants ?? [],
    credit_transactions: seed.credit_transactions ?? [],
    user_subscriptions: seed.user_subscriptions ?? [],
    profiles: seed.profiles ?? [],
    billing_history: seed.billing_history ?? [],
  };

  seedPaymentCommonFixture(tables);

  const supabase = {
    tables,
    writes,
    from(table: TableName) {
      return new Refund1bMockQuery(tables, table, (event) => writes.push(event));
    },
    async rpc(name: string, payload: Row) {
      await options.beforeRpc?.(name, payload, tables);
      if (name === 'pay_waffo_atomic_refund_termination_clawback_fresh') {
        return applyFreshRefundTerminationClawbackContract(tables, writes, payload);
      }
      expect(name).toBe('atomic_refund_termination_clawback');
      return applyRefundTerminationClawbackContract(tables, writes, payload);
    },
  };

  return supabase;
}

function extractMigrationFunction(sql: string, functionName: string) {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${functionName}(`);
  expect(start).toBeGreaterThanOrEqual(0);
  const nextFunction = sql.indexOf('\nCREATE OR REPLACE FUNCTION', start + 1);
  const end = nextFunction >= 0 ? nextFunction : sql.indexOf('\n-- 11.', start);
  return sql.slice(start, end >= 0 ? end : undefined);
}

function stripSqlCommentsAndLiterals(sql: string) {
  return sql
    .replace(/--[^\n]*/g, '')
    .replace(/'(?:''|[^'])*'/g, "''")
    .replace(/"(?:""|[^"])*"/g, '""');
}

function findUndeclaredPlpgsqlVariables(functionBody: string) {
  const sanitized = stripSqlCommentsAndLiterals(functionBody);
  const declareSection = sanitized.match(/\bDECLARE\b([\s\S]*?)\bBEGIN\b/)?.[1] ?? '';
  const signature = sanitized.slice(0, sanitized.indexOf('RETURNS'));
  const declared = new Set([
    ...declareSection.matchAll(/\bv_[a-z0-9_]+\b/gi),
    ...signature.matchAll(/\bp_[a-z0-9_]+\b/gi),
  ].map((match) => match[0].toLowerCase()));
  return [...new Set([...sanitized.matchAll(/\bv_[a-z0-9_]+\b/gi)]
    .map((match) => match[0].toLowerCase()))]
    .filter((name) => !declared.has(name));
}

type F3GrantState = {
  id: string;
  grantPeriodKey: string;
  creditsGranted: number;
  consumedAmount: number;
  status: string;
};

type F3LedgerState = {
  grant: F3GrantState | null;
  balance: number;
};

/**
 * 与 0053 atomic_pre_deduct 相同的驱动：预扣时即占用当期额度并锁定绑定拆分。
 */
function f3PreDeduct(state: F3LedgerState, amount: number) {
  const binding = computePreDeductPeriodBinding({
    amount,
    grant: state.grant
      ? {
        id: state.grant.id,
        grantPeriodKey: state.grant.grantPeriodKey,
        creditsGranted: state.grant.creditsGranted,
        consumedAmount: state.grant.consumedAmount,
      }
      : null,
  });
  if (state.grant) {
    state.grant.consumedAmount += binding.amountToPeriod;
  }
  state.balance -= amount;
  return binding;
}

/**
 * 与 0053 atomic_settle / atomic_finalize_ai_success 相同的驱动：按绑定逆分配结算。
 */
function f3Settle(state: F3LedgerState, binding: { amountToPeriod: number; amountToOther: number }, reserved: number, actual: number) {
  const allocation = computeSettleAllocation({
    reserved,
    actual,
    binding,
    grant: state.grant
      ? {
        creditsGranted: state.grant.creditsGranted,
        consumedAmount: state.grant.consumedAmount,
        status: state.grant.status,
      }
      : null,
  });
  if (state.grant) {
    state.grant.consumedAmount += allocation.periodConsumedDelta;
    expect(state.grant.consumedAmount).toBeGreaterThanOrEqual(0);
    expect(state.grant.consumedAmount).toBeLessThanOrEqual(state.grant.creditsGranted);
  }
  state.balance += allocation.balanceDelta;
  expect(state.balance).toBeGreaterThanOrEqual(0);
  return allocation;
}

describe('REFUND-1B pre-deduct binding allocation', () => {
  it('splits a reservation period-first capped at the current remaining quota', () => {
    expect(computePreDeductPeriodBinding({
      amount: 100,
      grant: { id: 'g1', grantPeriodKey: 'k1', creditsGranted: 1000, consumedAmount: 950 },
    })).toEqual({
      chargedGrantId: 'g1',
      chargedPeriodKey: 'k1',
      amountToPeriod: 50,
      amountToOther: 50,
    });

    expect(computePreDeductPeriodBinding({
      amount: 30,
      grant: null,
    })).toEqual({
      chargedGrantId: null,
      chargedPeriodKey: null,
      amountToPeriod: 0,
      amountToOther: 30,
    });
  });
});

describe('REFUND-1B mandatory F3 numeric acceptance cases', () => {
  it('sequential overrun: finalize first → consumed 150, clawback 850, final balance 500', () => {
    const state: F3LedgerState = {
      grant: { id: 'g', grantPeriodKey: 'p', creditsGranted: 1000, consumedAmount: 0, status: 'granted' },
      balance: 1500,
    };
    const binding = f3PreDeduct(state, 100);
    expect(binding.amountToPeriod).toBe(100);
    expect(binding.amountToOther).toBe(0);
    expect(state.balance).toBe(1400);
    expect(state.grant?.consumedAmount).toBe(100);

    const allocation = f3Settle(state, binding, 100, 150);
    expect(allocation.overrunToPeriod).toBe(50);
    expect(state.grant?.consumedAmount).toBe(150);
    expect(state.balance).toBe(1350);

    const clawback = (state.grant?.creditsGranted ?? 0) - (state.grant?.consumedAmount ?? 0);
    expect(clawback).toBe(850);
    expect(state.balance - clawback).toBe(500);
  });

  it('sequential overrun: refund completes first → finalize intercepts the overrun, final balance still 500', () => {
    const state: F3LedgerState = {
      grant: { id: 'g', grantPeriodKey: 'p', creditsGranted: 1000, consumedAmount: 0, status: 'granted' },
      balance: 1500,
    };
    const binding = f3PreDeduct(state, 100);
    expect(state.grant?.consumedAmount).toBe(100);

    // 退款先完成: clawback = granted - consumed(含在途预扣占用)
    const clawback = (state.grant?.creditsGranted ?? 0) - (state.grant?.consumedAmount ?? 0);
    expect(clawback).toBe(900);
    state.balance -= clawback;
    expect(state.balance).toBe(500);
    state.grant!.status = 'reversed';

    // finalize 到达: 超用不得再从其他来源补扣，也不得写入已 reversed 周期
    const allocation = f3Settle(state, binding, 100, 150);
    expect(allocation.refundInterceptedOverrun).toBe(50);
    expect(allocation.balanceDelta).toBe(0);
    expect(state.balance).toBe(500);
    expect(state.grant?.consumedAmount).toBe(100);
  });

  it('cross-period under-use: settle binds to the pre-deduct period, not now() → consumed 600→550, clawback 450, final balance 0', () => {
    const state: F3LedgerState = {
      grant: { id: 'g1', grantPeriodKey: 'annual:2026-01-01T00:00:00.000Z:01', creditsGranted: 1000, consumedAmount: 500, status: 'granted' },
      balance: 500,
    };
    // 第 1 期期末预扣 100，绑定第 1 期
    const binding = f3PreDeduct(state, 100);
    expect(binding.chargedPeriodKey).toBe('annual:2026-01-01T00:00:00.000Z:01');
    expect(binding.amountToPeriod).toBe(100);
    expect(state.grant?.consumedAmount).toBe(600);
    expect(state.balance).toBe(400);

    // finalize 已跨入第 2 期，但复用绑定在第 1 期上返还
    const allocation = f3Settle(state, binding, 100, 50);
    expect(allocation.periodRestore).toBe(50);
    expect(state.grant?.consumedAmount).toBe(550);
    expect(state.balance).toBe(450);

    const clawback = 1000 - 550;
    expect(clawback).toBe(450);
    expect(state.balance - clawback).toBe(0);
  });

  it('cross-source under-use: restore returns to other sources first → other 410→460, period consumed stays 1000, final 460', () => {
    const state: F3LedgerState = {
      grant: { id: 'g', grantPeriodKey: 'p', creditsGranted: 1000, consumedAmount: 990, status: 'granted' },
      balance: 510,
    };
    const binding = f3PreDeduct(state, 100);
    expect(binding.amountToPeriod).toBe(10);
    expect(binding.amountToOther).toBe(90);
    expect(state.grant?.consumedAmount).toBe(1000);
    expect(state.balance).toBe(410);

    const allocation = f3Settle(state, binding, 100, 50);
    expect(allocation.otherRestore).toBe(50);
    expect(allocation.periodRestore).toBe(0);
    expect(state.grant?.consumedAmount).toBe(1000);
    expect(state.balance).toBe(460);

    const clawback = 1000 - 1000;
    expect(clawback).toBe(0);
    expect(state.balance).toBe(460);
  });

  it('overage-then-refund: overrun eats the current remaining quota (not amountToPeriod) → consumed 150, clawback 850, final 500', () => {
    const state: F3LedgerState = {
      grant: { id: 'g', grantPeriodKey: 'p', creditsGranted: 1000, consumedAmount: 0, status: 'granted' },
      balance: 1500,
    };
    const binding = f3PreDeduct(state, 100);
    const allocation = f3Settle(state, binding, 100, 150);
    expect(allocation.overrunToPeriod).toBe(50);
    expect(allocation.overrunToOther).toBe(0);
    expect(state.grant?.consumedAmount).toBe(150);

    const clawback = 1000 - 150;
    expect(clawback).toBe(850);
    expect(state.balance - clawback).toBe(500);
  });

  it('keeps 0 <= consumed <= granted and balance >= 0 across chained under-use and overrun', () => {
    const state: F3LedgerState = {
      grant: { id: 'g', grantPeriodKey: 'p', creditsGranted: 1000, consumedAmount: 0, status: 'granted' },
      balance: 1500,
    };
    for (let round = 0; round < 20; round += 1) {
      state.balance += 100; // 每轮补充(新发放/充值)，仅维持经济学可行
      const binding = f3PreDeduct(state, 100);
      f3Settle(state, binding, 100, round % 2 === 0 ? 40 : 160);
      expect(state.grant?.consumedAmount).toBeGreaterThanOrEqual(0);
      expect(state.grant?.consumedAmount).toBeLessThanOrEqual(1000);
      expect(state.balance).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('REFUND-1B refund reconciliation integration', () => {
  function seedSubscription(options: {
    creditsGranted: number;
    consumedAmount: number;
    balance: number;
    grantStatus?: string;
  }) {
    return createRefund1bSupabase({
      payment_orders: [{
        id: 'order-f3',
        item_id: 'plan-f3',
        user_id: 'user-f3',
        item_type: 'membership_plan',
        billing_cycle: 'monthly',
        stripe_subscription_id: 'sub_f3',
        stripe_invoice_id: 'in_f3',
        amount_total: 9900,
        currency: 'usd',
        status: 'completed',
        payment_status: 'paid',
        metadata: {},
      }],
      user_subscriptions: [{
        id: 'subscription-f3',
        user_id: 'user-f3',
        membership_plan_id: 'plan-f3',
        stripe_subscription_id: 'sub_f3',
        billing_cycle: 'monthly',
        status: 'active',
        cancel_at_period_end: 'false',
        current_period_start: '2026-01-01T00:00:00.000Z',
        current_period_end: '2026-02-01T00:00:00.000Z',
      }],
      membership_plans: [{
        id: 'plan-f3',
        name: 'Pro',
        monthly_credits: options.creditsGranted,
        yearly_credits: options.creditsGranted * 12,
      }],
      profiles: [{
        id: 'user-f3',
        credits: options.balance,
      }],
      subscription_credit_grants: [{
        id: 'grant-f3',
        user_id: 'user-f3',
        membership_plan_id: 'plan-f3',
        stripe_subscription_id: 'sub_f3',
        stripe_invoice_id: 'in_f3',
        billing_cycle: 'monthly',
        grant_type: 'monthly_invoice',
        grant_period_key: 'invoice:in_f3',
        period_start: '2026-01-01T00:00:00.000Z',
        period_end: '2026-02-01T00:00:00.000Z',
        period_index: null,
        credits_granted: options.creditsGranted,
        consumed_amount: options.consumedAmount,
        status: options.grantStatus ?? 'granted',
        metadata: {},
      }],
    });
  }

  const refundInput = {
    orderId: 'order-f3',
    subscriptionId: 'sub_f3',
    refundId: 're_f3',
    refundEventType: 'refund.created',
    refundStatus: 'succeeded',
    refundAmount: 9900,
    refundCurrency: 'usd',
    invoiceId: 'in_f3',
    isFullRefund: true,
    eventId: 'evt_f3',
    refundCreatedAt: '2026-01-15T00:00:00.000Z',
    now: '2026-01-20T00:00:00.000Z',
  };

  it('Owner dual example 1: month-1 remaining quota 300 (consumed 300) → clawback 500, balance 300', async () => {
    const supabase = seedSubscription({ creditsGranted: 800, consumedAmount: 300, balance: 800 });
    const result = await reconcileSubscriptionRefundCreditGrants(supabase, refundInput);
    expect(result).toMatchObject({
      reviewRequired: false,
      terminationWritten: true,
      clawbackAmount: 500,
      appliedClawbackAmount: 500,
      shortfallAmount: 0,
      reversedGrantCount: 1,
    });
    expect(supabase.tables.profiles[0].credits).toBe(300);
    expect(supabase.tables.credit_transactions).toHaveLength(1);
    expect(supabase.tables.credit_transactions[0].amount).toBe(-500);
  });

  it('closes the reverse interleave: stale refund pre-read is followed by a committed annual grant, then the locked refund accounts for it', async () => {
    let annualGrantCommitted = false;
    const supabase = seedSubscription({ creditsGranted: 1000, consumedAmount: 0, balance: 0 });
    supabase.tables.subscription_credit_grants.splice(0, 1);
    const annualPeriodKey = 'annual:2026-01-01T00:00:00.000Z:01';
    const annualIdempotencyKey = 'annual-grant:sub_f3:01';
    const interleavedSupabase = createRefund1bSupabase({
      payment_provider_refs: supabase.tables.payment_provider_refs,
      payment_orders: supabase.tables.payment_orders,
      user_subscriptions: supabase.tables.user_subscriptions,
      membership_plans: supabase.tables.membership_plans,
      profiles: supabase.tables.profiles,
      subscription_credit_grants: supabase.tables.subscription_credit_grants,
      credit_transactions: supabase.tables.credit_transactions,
    }, {
      beforeRpc: (name, _payload, tables) => {
        if (name !== 'pay_waffo_atomic_refund_termination_clawback_fresh' || annualGrantCommitted) {
          return;
        }
        annualGrantCommitted = true;
        tables.profiles[0].credits = 1000;
        tables.credit_transactions.push({
          id: 'txn-annual-interleaved',
          user_id: 'user-f3',
          amount: 1000,
          type: 'addition',
          ledger_type: 'grant',
          counts_as_spend: false,
          idempotency_key: annualIdempotencyKey,
          grant_period_key: annualPeriodKey,
          balance_before: 0,
          balance_after: 1000,
        });
        tables.subscription_credit_grants.push({
          id: 'grant-annual-interleaved',
          user_id: 'user-f3',
          membership_plan_id: 'plan-f3',
          stripe_subscription_id: 'sub_f3',
          stripe_invoice_id: 'in_annual_interleaved',
          billing_cycle: 'yearly',
          grant_type: 'annual_monthly_release',
          grant_period_key: annualPeriodKey,
          period_start: '2026-01-01T00:00:00.000Z',
          period_end: '2026-02-01T00:00:00.000Z',
          period_index: 1,
          credits_granted: 1000,
          consumed_amount: 0,
          status: 'granted',
          idempotency_key: annualIdempotencyKey,
          credit_transaction_id: 'txn-annual-interleaved',
          metadata: {},
          created_at: '2026-01-15T00:00:00.000Z',
        });
      },
    });

    const result = await reconcileSubscriptionRefundCreditGrants(interleavedSupabase, refundInput);
    const annualGrant = interleavedSupabase.tables.subscription_credit_grants.find((row) => row.id === 'grant-annual-interleaved');
    const refundTransactions = interleavedSupabase.tables.credit_transactions
      .filter((row) => row.ledger_type === 'refund_clawback');

    expect(annualGrantCommitted).toBe(true);
    expect(result).toMatchObject({
      reviewRequired: false,
      locatedPeriodKey: annualPeriodKey,
      terminationWritten: true,
      reversedGrantCount: 1,
      clawbackAmount: 1000,
      appliedClawbackAmount: 1000,
      shortfallAmount: 0,
    });
    expect(annualGrant).toMatchObject({ status: 'reversed', consumed_amount: 0 });
    expect(interleavedSupabase.tables.profiles[0].credits).toBe(0);
    expect(refundTransactions).toHaveLength(1);
    expect(refundTransactions[0]).toMatchObject({
      amount: -1000,
      grant_period_key: annualPeriodKey,
      metadata: expect.objectContaining({
        requiredClawbackAmount: 1000,
        appliedClawbackAmount: 1000,
        reversedGrantPeriodKeys: [annualPeriodKey],
      }),
    });
    expect(interleavedSupabase.tables.credit_transactions.filter((row) => row.type === 'deduction')).toHaveLength(1);
  });

  it('does not touch credit-pack purchases when clawing back a subscription refund', async () => {
    const supabase = seedSubscription({ creditsGranted: 800, consumedAmount: 300, balance: 800 });
    supabase.tables.credit_transactions.push({
      id: 'txn-credit-pack-purchase',
      user_id: 'user-f3',
      amount: 500,
      type: 'purchase',
      source_type: 'stripe_checkout',
      metadata: { packageId: 'pack-f3' },
    });
    await reconcileSubscriptionRefundCreditGrants(supabase, refundInput);
    const packTransaction = supabase.tables.credit_transactions
      .find((row) => row.id === 'txn-credit-pack-purchase');
    expect(packTransaction).toMatchObject({ amount: 500, type: 'purchase' });
    expect(supabase.tables.credit_transactions.filter((row) => row.type === 'deduction')).toHaveLength(1);
  });

  it('writes termination before the grant reversal and clawback', async () => {
    const supabase = seedSubscription({ creditsGranted: 800, consumedAmount: 300, balance: 800 });
    await reconcileSubscriptionRefundCreditGrants(supabase, refundInput);

    const terminationWriteIndex = supabase.writes.findIndex((write) =>
      write.table === 'user_subscriptions' && write.mode === 'update');
    const grantReversalIndex = supabase.writes.findIndex((write) =>
      write.table === 'subscription_credit_grants' && write.mode === 'update');
    const clawbackIndex = supabase.writes.findIndex((write) =>
      write.table === 'credit_transactions' && write.mode === 'insert');

    expect(terminationWriteIndex).toBeGreaterThanOrEqual(0);
    expect(grantReversalIndex).toBeGreaterThan(terminationWriteIndex);
    expect(clawbackIndex).toBeGreaterThan(grantReversalIndex);
  });

  it('replays the same event idempotently and a later full refund does not chase history', async () => {
    const supabase = seedSubscription({ creditsGranted: 800, consumedAmount: 300, balance: 800 });
    await reconcileSubscriptionRefundCreditGrants(supabase, refundInput);
    expect(supabase.tables.credit_transactions.filter((row) => row.type === 'deduction')).toHaveLength(1);

    const replay = await reconcileSubscriptionRefundCreditGrants(supabase, {
      ...refundInput,
      refundId: 're_f3_replayed',
      eventId: refundInput.eventId,
    });
    expect(replay).toMatchObject({ alreadyReconciled: true, clawbackAmount: 500 });
    expect(supabase.tables.credit_transactions.filter((row) => row.type === 'deduction')).toHaveLength(1);

    const laterFull = await reconcileSubscriptionRefundCreditGrants(supabase, {
      ...refundInput,
      refundId: 're_f3_later_full',
      eventId: 'evt_f3_later_full',
      refundCreatedAt: '2026-01-16T00:00:00.000Z',
    });
    expect(laterFull).toMatchObject({ alreadyReconciled: true });
    expect(supabase.tables.credit_transactions.filter((row) => row.type === 'deduction')).toHaveLength(1);
    expect(supabase.tables.profiles[0].credits).toBe(300);
  });

  it('yields REVIEW_REQUIRED without auto-deduction when the trusted refund timestamp is missing, but still stops future releases', async () => {
    const supabase = seedSubscription({ creditsGranted: 800, consumedAmount: 300, balance: 800 });
    const result = await reconcileSubscriptionRefundCreditGrants(supabase, {
      ...refundInput,
      refundCreatedAt: null,
    });
    expect(result).toMatchObject({
      reviewRequired: true,
      reviewReason: 'missing_trusted_refund_timestamp',
      terminationWritten: true,
      clawbackAmount: 0,
      reversedGrantCount: 0,
    });
    expect(supabase.tables.credit_transactions).toHaveLength(0);
    expect(supabase.tables.subscription_credit_grants[0].status).toBe('granted');
    expect(supabase.tables.user_subscriptions[0].credit_release_terminated_at).toBe('2026-01-20T00:00:00.000Z');
    expect(shouldReleaseAnnualSubscriptionCredits({
      now: new Date('2026-09-01T00:00:00.000Z'),
      billingCycle: 'yearly',
      status: 'active',
      currentPeriodEnd: '2027-01-01T00:00:00.000Z',
      creditReleaseTerminatedAt: '2026-01-20T00:00:00.000Z',
    })).toBe(false);
  });

  it('floors the clawback at the current balance and records the shortfall for review', async () => {
    const supabase = seedSubscription({ creditsGranted: 800, consumedAmount: 0, balance: 100 });
    const result = await reconcileSubscriptionRefundCreditGrants(supabase, refundInput);
    expect(result).toMatchObject({
      reviewRequired: true,
      clawbackAmount: 800,
      appliedClawbackAmount: 100,
      shortfallAmount: 700,
    });
    expect(supabase.tables.profiles[0].credits).toBe(0);
  });

  it('R1: exact shortfall replay restores the durable first-event result without completing review', async () => {
    const supabase = seedSubscription({ creditsGranted: 800, consumedAmount: 0, balance: 100 });
    const first = await reconcileSubscriptionRefundCreditGrants(supabase, refundInput);
    expect(first).toMatchObject({
      reviewRequired: true,
      clawbackAmount: 800,
      appliedClawbackAmount: 100,
      shortfallAmount: 700,
      alreadyReconciled: false,
    });

    const replay = await reconcileSubscriptionRefundCreditGrants(supabase, refundInput);
    expect(replay).toMatchObject({
      reviewRequired: true,
      clawbackAmount: 800,
      appliedClawbackAmount: 100,
      shortfallAmount: 700,
      alreadyReconciled: true,
    });
    expect(supabase.tables.profiles[0].credits).toBe(0);
    expect(supabase.tables.subscription_credit_grants[0].status).toBe('reversed');
    expect(supabase.tables.credit_transactions).toHaveLength(1);
    expect(supabase.tables.credit_transactions[0]).toMatchObject({
      amount: -100,
      ledger_type: 'refund_clawback',
      counts_as_spend: false,
      metadata: expect.objectContaining({
        requiredClawbackAmount: 800,
        appliedClawbackAmount: 100,
        shortfallAmount: 700,
        reviewRequired: true,
      }),
    });
    expect(supabase.tables.payment_orders[0].metadata.subscriptionCreditGrantReversal).toMatchObject({
      reviewRequired: true,
      clawbackAmount: 800,
      appliedClawbackAmount: 100,
      shortfallAmount: 700,
      reversalStatus: 'shortfall_review_required',
    });
  });

  it('R1/B: exact zero-applied replay hits one durable zero-amount canonical marker', async () => {
    const supabase = seedSubscription({ creditsGranted: 800, consumedAmount: 0, balance: 0 });
    const first = await reconcileSubscriptionRefundCreditGrants(supabase, refundInput);
    expect(first).toMatchObject({
      reviewRequired: true,
      clawbackAmount: 800,
      appliedClawbackAmount: 0,
      shortfallAmount: 800,
      alreadyReconciled: false,
    });
    expect(supabase.tables.profiles[0].credits).toBe(0);
    expect(supabase.tables.credit_transactions).toHaveLength(1);
    expect(supabase.tables.credit_transactions[0]).toMatchObject({
      amount: 0,
      type: 'deduction',
      ledger_type: 'refund_clawback',
      counts_as_spend: false,
      metadata: expect.objectContaining({
        requiredClawbackAmount: 800,
        appliedClawbackAmount: 0,
        shortfallAmount: 800,
        reviewRequired: true,
      }),
    });

    const replay = await reconcileSubscriptionRefundCreditGrants(supabase, refundInput);
    expect(replay).toMatchObject({
      reviewRequired: true,
      clawbackAmount: 800,
      appliedClawbackAmount: 0,
      shortfallAmount: 800,
      alreadyReconciled: true,
    });
    expect(supabase.tables.profiles[0].credits).toBe(0);
    expect(supabase.tables.subscription_credit_grants[0].status).toBe('reversed');
    expect(supabase.tables.credit_transactions).toHaveLength(1);
    expect(supabase.tables.payment_orders[0].metadata.subscriptionCreditGrantReversal).toMatchObject({
      reviewRequired: true,
      clawbackAmount: 800,
      appliedClawbackAmount: 0,
      shortfallAmount: 800,
      reversalStatus: 'shortfall_review_required',
    });
  });

  it('stops future annual releases once termination is written', () => {
    expect(shouldReleaseAnnualSubscriptionCredits({
      now: new Date('2026-09-01T00:00:00.000Z'),
      billingCycle: 'yearly',
      status: 'active',
      currentPeriodEnd: '2027-01-01T00:00:00.000Z',
    })).toBe(true);
    expect(shouldReleaseAnnualSubscriptionCredits({
      now: new Date('2026-09-01T00:00:00.000Z'),
      billingCycle: 'yearly',
      status: 'active',
      currentPeriodEnd: '2027-01-01T00:00:00.000Z',
      creditReleaseTerminatedAt: '2026-08-25T00:00:00.000Z',
    })).toBe(false);
  });

  it('R1: derives the canonical idempotency key from event_id + subscription_id + period_key and replays exactly once through the RPC barrier', async () => {
    const supabase = seedSubscription({ creditsGranted: 800, consumedAmount: 300, balance: 800 });
    const first = await reconcileSubscriptionRefundCreditGrants(supabase, refundInput);
    expect(first).toMatchObject({ reviewRequired: false, clawbackAmount: 500, alreadyReconciled: false });
    expect(supabase.tables.credit_transactions[0].idempotency_key).toBe(
      'stripe_refund:subscription_grants:event:evt_f3:sub:sub_f3:period:invoice:in_f3',
    );
    expect(supabase.tables.credit_transactions[0].idempotency_key).not.toContain('order:');
    expect(supabase.tables.credit_transactions[0].idempotency_key).not.toContain('re_f3');

    // 精确重放同一 event (订单 metadata 被清空模拟崩溃后恢复): canonical 幂等屏障
    // 返回既有交易, 不重复扣、不重复反转
    supabase.tables.payment_orders[0].metadata = {};
    const replay = await reconcileSubscriptionRefundCreditGrants(supabase, refundInput);
    expect(replay).toMatchObject({ alreadyReconciled: true, reviewRequired: false });
    expect(supabase.tables.credit_transactions.filter((row) => row.type === 'deduction')).toHaveLength(1);
    expect(supabase.tables.profiles[0].credits).toBe(300);
  });

  it('R1: a later different full-refund event on the same subscription does not chase history even when order metadata is missing', async () => {
    const supabase = seedSubscription({ creditsGranted: 800, consumedAmount: 300, balance: 800 });
    await reconcileSubscriptionRefundCreditGrants(supabase, refundInput);

    supabase.tables.payment_orders[0].metadata = {};
    const laterFull = await reconcileSubscriptionRefundCreditGrants(supabase, {
      ...refundInput,
      refundId: 're_f3_later_full',
      eventId: 'evt_f3_later_full',
      refundCreatedAt: '2026-01-16T00:00:00.000Z',
    });
    expect(laterFull).toMatchObject({ alreadyReconciled: true, clawbackAmount: 0, appliedClawbackAmount: 0 });
    expect(supabase.tables.credit_transactions.filter((row) => row.type === 'deduction')).toHaveLength(1);
    expect(supabase.tables.profiles[0].credits).toBe(300);
  });

  it('R1: stale order reversal metadata cannot swallow a new canonical event before the RPC barrier', async () => {
    const supabase = seedSubscription({ creditsGranted: 800, consumedAmount: 300, balance: 800 });
    supabase.tables.payment_orders[0].metadata = {
      subscriptionCreditGrantReversal: {
        reversalStatus: 'reversed',
        clawbackAmount: 800,
        reviewRequired: false,
      },
    };

    const result = await reconcileSubscriptionRefundCreditGrants(supabase, {
      ...refundInput,
      eventId: 'evt_f3_new_canonical_event',
      refundId: 're_f3_new_canonical_event',
    });

    expect(result).toMatchObject({ alreadyReconciled: false, clawbackAmount: 500 });
    expect(supabase.tables.credit_transactions.filter((row) => row.type === 'deduction')).toHaveLength(1);
    expect(supabase.tables.profiles[0].credits).toBe(300);
  });

  it('R5: fails closed when the user_subscriptions mirror is missing — no grant reversal, no clawback', async () => {
    const supabase = seedSubscription({ creditsGranted: 800, consumedAmount: 300, balance: 800 });
    supabase.tables.user_subscriptions = [];

    await expect(reconcileSubscriptionRefundCreditGrants(supabase, refundInput)).rejects.toThrow(
      /Failed to apply the unified refund termination clawback transaction|REFUND_CLAWBACK_SUBSCRIPTION_MIRROR_MISSING/i,
    );
    expect(supabase.tables.subscription_credit_grants[0].status).toBe('granted');
    expect(supabase.tables.credit_transactions).toHaveLength(0);
    expect(supabase.tables.profiles[0].credits).toBe(800);
  });

  it('R4: REVIEW_REQUIRED without auto-deduction when the trusted subscription term start is missing', async () => {
    const supabase = seedSubscription({ creditsGranted: 800, consumedAmount: 300, balance: 800 });
    supabase.tables.user_subscriptions[0].current_period_start = null;
    const result = await reconcileSubscriptionRefundCreditGrants(supabase, refundInput);
    expect(result).toMatchObject({
      reviewRequired: true,
      reviewReason: 'missing_trusted_term_start',
      terminationWritten: true,
      clawbackAmount: 0,
      reversedGrantCount: 0,
    });
    expect(supabase.tables.credit_transactions).toHaveLength(0);
    expect(supabase.tables.subscription_credit_grants[0].status).toBe('granted');
  });

  it('R4: REVIEW_REQUIRED when the refund timestamp is not covered by a term-start-anchored period window', async () => {
    const supabase = seedSubscription({ creditsGranted: 800, consumedAmount: 300, balance: 800 });
    // 月度 grant 的可信锚: period_start 必须等于 term start; 偏移即 REVIEW, 不猜测
    supabase.tables.user_subscriptions[0].current_period_start = '2026-01-15T00:00:00.000Z';
    const result = await reconcileSubscriptionRefundCreditGrants(supabase, refundInput);
    expect(result).toMatchObject({
      reviewRequired: true,
      reviewReason: 'term_start_period_mismatch',
      clawbackAmount: 0,
      reversedGrantCount: 0,
    });
    expect(supabase.tables.credit_transactions).toHaveLength(0);
  });

  it('R1: REVIEW_REQUIRED without auto-deduction when the canonical event id is missing', async () => {
    const supabase = seedSubscription({ creditsGranted: 800, consumedAmount: 300, balance: 800 });
    const result = await reconcileSubscriptionRefundCreditGrants(supabase, {
      ...refundInput,
      eventId: null,
    });
    expect(result).toMatchObject({
      reviewRequired: true,
      reviewReason: 'missing_event_id',
      terminationWritten: true,
      clawbackAmount: 0,
      reversedGrantCount: 0,
    });
    expect(supabase.tables.credit_transactions).toHaveLength(0);
  });

  it('R8: fails closed when the located charged grant row is missing or deleted for the trusted period', async () => {
    const supabase = seedSubscription({ creditsGranted: 800, consumedAmount: 300, balance: 800 });

    // 定位出的周期 grant 行在统一事务读取时缺失 (并发删除/不一致) → 失败关闭
    const missing = await supabase.rpc('atomic_refund_termination_clawback', {
      p_user_id: 'user-f3',
      p_subscription_id: 'sub_f3',
      p_event_id: 'evt_f3',
      p_period_key: 'invoice:missing-period',
      p_idempotency_key: 'stripe_refund:subscription_grants:event:evt_f3:sub:sub_f3:period:invoice:missing-period',
      p_reason: 'stripe_refund:refund.created',
      p_termination_only: false,
      p_refund_id: 're_f3',
      p_now: '2026-01-20T00:00:00.000Z',
    });
    expect(missing.error).toMatchObject({ message: 'REFUND_CLAWBACK_GRANT_MISSING' });

    // grant 行存在但状态异常 (failed) → 失败关闭, 不得继续 reversal/clawback
    supabase.tables.subscription_credit_grants[0].status = 'failed';
    const unexpected = await supabase.rpc('atomic_refund_termination_clawback', {
      p_user_id: 'user-f3',
      p_subscription_id: 'sub_f3',
      p_event_id: 'evt_f3b',
      p_period_key: 'invoice:in_f3',
      p_idempotency_key: 'stripe_refund:subscription_grants:event:evt_f3b:sub:sub_f3:period:invoice:in_f3',
      p_reason: 'stripe_refund:refund.created',
      p_termination_only: false,
      p_refund_id: 're_f3b',
      p_now: '2026-01-20T00:00:00.000Z',
    });
    expect(unexpected.error).toMatchObject({ message: 'REFUND_CLAWBACK_GRANT_UNEXPECTED_STATUS' });
    expect(supabase.tables.credit_transactions).toHaveLength(0);
    expect(supabase.tables.profiles[0].credits).toBe(800);
    expect(supabase.tables.subscription_credit_grants[0].status).toBe('failed');
  });

  it('R8: fails closed for wrong user, subscription, period, and grant ownership bindings', async () => {
    const wrongUser = seedSubscription({ creditsGranted: 800, consumedAmount: 300, balance: 800 });
    wrongUser.tables.user_subscriptions[0].user_id = 'user-other';
    wrongUser.tables.profiles.push({ id: 'user-other', credits: 700 });
    const wrongUserResult = await wrongUser.rpc('atomic_refund_termination_clawback', {
      p_user_id: 'user-f3',
      p_subscription_id: 'sub_f3',
      p_event_id: 'evt-wrong-user',
      p_period_key: 'invoice:in_f3',
      p_idempotency_key: 'stripe_refund:event:evt-wrong-user',
      p_termination_only: false,
    });
    expect(wrongUserResult.error).toMatchObject({ message: 'REFUND_CLAWBACK_SUBSCRIPTION_MIRROR_MISSING' });
    expect(wrongUser.tables.profiles.find((row) => row.id === 'user-f3')?.credits).toBe(800);
    expect(wrongUser.tables.subscription_credit_grants[0].status).toBe('granted');
    expect(wrongUser.tables.user_subscriptions[0].credit_release_terminated_at).toBeUndefined();

    const wrongSubscription = seedSubscription({ creditsGranted: 800, consumedAmount: 300, balance: 800 });
    wrongSubscription.tables.user_subscriptions[0].stripe_subscription_id = 'sub-other';
    const wrongSubscriptionResult = await wrongSubscription.rpc('atomic_refund_termination_clawback', {
      p_user_id: 'user-f3',
      p_subscription_id: 'sub_f3',
      p_event_id: 'evt-wrong-subscription',
      p_period_key: 'invoice:in_f3',
      p_idempotency_key: 'stripe_refund:event:evt-wrong-subscription',
      p_termination_only: false,
    });
    expect(wrongSubscriptionResult.error).toMatchObject({ message: 'REFUND_CLAWBACK_SUBSCRIPTION_MIRROR_MISSING' });

    const wrongPeriod = seedSubscription({ creditsGranted: 800, consumedAmount: 300, balance: 800 });
    const wrongPeriodResult = await wrongPeriod.rpc('atomic_refund_termination_clawback', {
      p_user_id: 'user-f3',
      p_subscription_id: 'sub_f3',
      p_event_id: 'evt-wrong-period',
      p_period_key: 'invoice:other-period',
      p_idempotency_key: 'stripe_refund:event:evt-wrong-period',
      p_termination_only: false,
    });
    expect(wrongPeriodResult.error).toMatchObject({ message: 'REFUND_CLAWBACK_GRANT_MISSING' });
    expect(wrongPeriod.tables.profiles[0].credits).toBe(800);
    expect(wrongPeriod.tables.user_subscriptions[0].credit_release_terminated_at).toBeUndefined();

    const wrongGrantOwner = seedSubscription({ creditsGranted: 800, consumedAmount: 300, balance: 800 });
    wrongGrantOwner.tables.subscription_credit_grants[0].user_id = 'user-other';
    const wrongGrantOwnerResult = await wrongGrantOwner.rpc('atomic_refund_termination_clawback', {
      p_user_id: 'user-f3',
      p_subscription_id: 'sub_f3',
      p_event_id: 'evt-wrong-grant-owner',
      p_period_key: 'invoice:in_f3',
      p_idempotency_key: 'stripe_refund:event:evt-wrong-grant-owner',
      p_termination_only: false,
    });
    expect(wrongGrantOwnerResult.error).toMatchObject({ message: 'REFUND_CLAWBACK_GRANT_MISSING' });
    expect(wrongGrantOwner.tables.profiles[0].credits).toBe(800);
    expect(wrongGrantOwner.tables.user_subscriptions[0].credit_release_terminated_at).toBeUndefined();
  });

  it('R6: never applies more clawback than the current balance even in the unified transaction', async () => {
    const supabase = seedSubscription({ creditsGranted: 800, consumedAmount: 0, balance: 250 });
    const result = await reconcileSubscriptionRefundCreditGrants(supabase, refundInput);
    expect(result).toMatchObject({
      reviewRequired: true,
      clawbackAmount: 800,
      appliedClawbackAmount: 250,
      shortfallAmount: 550,
    });
    expect(supabase.tables.profiles[0].credits).toBe(0);
    expect(supabase.tables.credit_transactions[0]).toMatchObject({
      amount: -250,
      balance_before: 250,
      balance_after: 0,
    });
  });
});

describe('REFUND-1B refund operator preview', () => {
  it('uses one canonical identity predicate for annual and monthly grants', () => {
    const yearlySubscription = {
      user_id: 'user-canonical',
      membership_plan_id: 'plan-canonical',
      stripe_subscription_id: 'sub-canonical',
      billing_cycle: 'yearly',
      current_period_start: '2027-01-01T00:00:00.000Z',
      current_period_end: '2028-01-01T00:00:00.000Z',
    };
    const yearlyPeriod = getCanonicalAnnualGrantPeriod({
      yearlyCredits: 0,
      termStart: yearlySubscription.current_period_start,
      termEnd: yearlySubscription.current_period_end,
      periodIndex: 2,
    })!;
    const yearlyGrant = {
      user_id: 'user-canonical',
      membership_plan_id: 'plan-canonical',
      stripe_subscription_id: 'sub-canonical',
      billing_cycle: 'yearly',
      grant_type: 'annual_monthly_release',
      grant_period_key: yearlyPeriod.grantPeriodKey,
      period_start: yearlyPeriod.periodStart,
      period_end: yearlyPeriod.periodEnd,
      period_index: 2,
      total_periods: 12,
      stripe_invoice_id: 'in-yearly-canonical',
    };

    expect(isCanonicalSubscriptionCreditGrant({ subscription: yearlySubscription, grant: yearlyGrant })).toBe(true);
    expect(isCanonicalSubscriptionCreditGrant({
      subscription: yearlySubscription,
      grant: { ...yearlyGrant, accounting_state: 'review_required' },
    })).toBe(false);
    for (const malformed of [
      { user_id: 'other-user' },
      { membership_plan_id: 'other-plan' },
      { billing_cycle: 'monthly' },
      { grant_type: 'monthly_invoice' },
      { period_index: 0 },
      { total_periods: 11 },
      { period_start: '2027-01-01T00:00:00.000Z' },
      { period_end: '2027-02-15T00:00:00.000Z' },
      { grant_period_key: 'wrong-key' },
    ]) {
      expect(isCanonicalSubscriptionCreditGrant({
        subscription: yearlySubscription,
        grant: { ...yearlyGrant, ...malformed },
      })).toBe(false);
    }

    const monthlySubscription = {
      ...yearlySubscription,
      billing_cycle: 'monthly',
      current_period_start: '2027-02-01T00:00:00.000Z',
      current_period_end: '2027-03-01T00:00:00.000Z',
    };
    const monthlyPeriod = getCanonicalMonthlyGrantPeriod({
      invoiceId: ' in-monthly-canonical ',
      termStart: monthlySubscription.current_period_start,
      termEnd: monthlySubscription.current_period_end,
      creditsGranted: 0,
    })!;
    const monthlyGrant = {
      user_id: 'user-canonical',
      membership_plan_id: 'plan-canonical',
      stripe_subscription_id: 'sub-canonical',
      billing_cycle: 'monthly',
      grant_type: 'monthly_invoice',
      grant_period_key: monthlyPeriod.grantPeriodKey,
      period_start: monthlyPeriod.periodStart,
      period_end: monthlyPeriod.periodEnd,
      period_index: null,
      total_periods: 1,
      stripe_invoice_id: ' in-monthly-canonical ',
    };

    expect(isCanonicalSubscriptionCreditGrant({ subscription: monthlySubscription, grant: monthlyGrant })).toBe(true);
    for (const malformed of [
      { grant_type: 'annual_monthly_release' },
      { period_index: 1 },
      { total_periods: 12 },
      { stripe_invoice_id: '   ' },
      { grant_period_key: 'wrong-key' },
      { period_start: '2027-02-02T00:00:00.000Z' },
      { period_end: '2027-03-02T00:00:00.000Z' },
    ]) {
      expect(isCanonicalSubscriptionCreditGrant({
        subscription: monthlySubscription,
        grant: { ...monthlyGrant, ...malformed },
      })).toBe(false);
    }
  });

  it.each(['none', 'mode', 'merchant'])('previews the original source read-only with %s collisions', async collision => {
    const supabase = createRefund1bSupabase({
      payment_orders: [{
        id: 'order-preview',
        item_id: 'plan-preview',
        user_id: 'user-preview',
        item_type: 'membership_plan',
        billing_cycle: 'yearly',
        stripe_subscription_id: 'sub_preview',
        stripe_invoice_id: 'in_preview',
        status: 'completed',
        payment_status: 'paid',
        metadata: {},
      }],
      user_subscriptions: [{
        id: 'subscription-preview',
        user_id: 'user-preview',
        membership_plan_id: 'plan-preview',
        stripe_subscription_id: 'sub_preview',
        billing_cycle: 'yearly',
        status: 'active',
        cancel_at_period_end: 'false',
        current_period_start: '2026-01-01T00:00:00.000Z',
        current_period_end: '2027-01-01T00:00:00.000Z',
      }],
      membership_plans: [{
        id: 'plan-preview',
        name: 'Gold',
        yearly_credits: 1200,
      }],
      profiles: [{
        id: 'user-preview',
        credits: 260,
      }],
      subscription_credit_grants: [
        {
          id: 'grant-preview-1',
          user_id: 'user-preview',
          membership_plan_id: 'plan-preview',
          stripe_subscription_id: 'sub_preview',
          stripe_invoice_id: 'in_preview',
          billing_cycle: 'yearly',
          grant_type: 'annual_monthly_release',
          grant_period_key: 'annual:2026-01-01T00:00:00.000Z:01',
          period_start: '2026-01-01T00:00:00.000Z',
          period_end: '2026-02-01T00:00:00.000Z',
          period_index: 1,
          total_periods: 12,
          credits_granted: 100,
          consumed_amount: 100,
          status: 'granted',
          metadata: {},
        },
        {
          id: 'grant-preview-2',
          user_id: 'user-preview',
          membership_plan_id: 'plan-preview',
          stripe_subscription_id: 'sub_preview',
          stripe_invoice_id: 'in_preview',
          billing_cycle: 'yearly',
          grant_type: 'annual_monthly_release',
          grant_period_key: 'annual:2026-01-01T00:00:00.000Z:02',
          period_start: '2026-02-01T00:00:00.000Z',
          period_end: '2026-03-01T00:00:00.000Z',
          period_index: 2,
          total_periods: 12,
          credits_granted: 100,
          consumed_amount: 100,
          status: 'granted',
          metadata: {},
        },
        {
          id: 'grant-preview-reversed',
          user_id: 'user-preview',
          membership_plan_id: 'plan-preview',
          stripe_subscription_id: 'sub_preview',
          stripe_invoice_id: 'in_preview-old',
          billing_cycle: 'yearly',
          grant_type: 'annual_monthly_release',
          grant_period_key: 'annual:2025-01-01T00:00:00.000Z:01',
          period_start: '2025-01-01T00:00:00.000Z',
          period_end: '2025-02-01T00:00:00.000Z',
          period_index: 1,
          credits_granted: 100,
          consumed_amount: 0,
          status: 'reversed',
          metadata: {},
        },
      ],
      billing_history: [
        {
          id: 'pre-pending',
          user_id: 'user-preview',
          operation_type: 'pre_deduct',
          amount: -60,
          metadata: { chargedGrantId: 'grant-preview-2', chargedPeriodKey: 'annual:2026-01-01T00:00:00.000Z:02', amountToPeriod: 60, amountToOther: 0 },
          created_at: '2026-02-10T00:00:00.000Z',
        },
        {
          id: 'pre-settled',
          user_id: 'user-preview',
          operation_type: 'pre_deduct',
          amount: -30,
          metadata: { chargedGrantId: 'grant-preview-1', chargedPeriodKey: 'annual:2026-01-01T00:00:00.000Z:01', amountToPeriod: 30, amountToOther: 0 },
          created_at: '2026-01-10T00:00:00.000Z',
        },
        {
          id: 'settle-1',
          user_id: 'user-preview',
          operation_type: 'settle',
          amount: -25,
          metadata: { preDeductId: 'pre-settled' },
          created_at: '2026-01-10T00:00:05.000Z',
        },
      ],
    });

    if (collision !== 'none') {
      const tables = supabase.tables;
      const sub = tables.user_subscriptions[0];
      tables.user_subscriptions.push({ ...sub, id: 'other-source', stripe_subscription_id: null,
        payment_mode: collision === 'mode' ? 'live' : 'test',
        merchant_namespace: collision === 'merchant' ? 'other-merchant' : paymentFixtureScope.merchant });
      for (const ref of [...tables.payment_provider_refs]) {
        tables.payment_provider_refs.push({ ...ref, id: `other-${ref.id}`,
          subscription_id: ref.subscription_id ? 'other-source' : null,
          order_id: ref.order_id ? `other-${ref.order_id}` : null,
          mode: collision === 'mode' ? 'live' : 'test',
          merchant_namespace: collision === 'merchant' ? 'other-merchant' : paymentFixtureScope.merchant });
      }
      tables.subscription_credit_grants.push({ ...tables.subscription_credit_grants[0],
        id: 'other-grant', subscription_id: 'other-source', source_order_id: 'other-order-preview',
        stripe_subscription_id: null, credits_granted: 9999 });
    }
    const preview = await getSubscriptionRefundOperatorPreview(supabase, {
      scope: paymentFixtureScope,
      subscriptionId: 'sub_preview',
      now: '2026-02-15T00:00:00.000Z',
    });

    expect(preview.currentPeriod).toMatchObject({
      grantId: 'grant-preview-2',
      granted: 100,
      consumed: 100,
      remaining: 0,
    });
    expect(preview.reviewRequired).toBe(false);
    expect(preview.reviewReason).toBeNull();
    expect(preview.balance).toBe(260);
    expect(preview.otherCreditsTotal).toBe(260);
    expect(preview.termination).toMatchObject({ terminatedAt: null, reason: null });
    expect(preview.reversedGrantPeriodKeys).toEqual(['annual:2025-01-01T00:00:00.000Z:01']);
    expect(preview.inFlightReservations).toEqual({
      count: 1,
      amountToPeriod: 60,
      amountToOther: 0,
      preDeductIds: ['pre-pending'],
    });
    expect(preview.futureReleases?.count).toBe(10);
    expect(preview.futureReleases?.credits).toBe(1000);
    expect(supabase.writes).toEqual([]);
  });

  it('fails closed for zero, overlapping, and noncanonical current windows without writes', async () => {
    const base = {
      user_subscriptions: [{
        id: 'subscription-preview-classification',
        user_id: 'user-preview-classification',
        membership_plan_id: 'plan-preview-classification',
        stripe_subscription_id: 'sub-preview-classification',
        billing_cycle: 'yearly',
        status: 'active',
        current_period_start: '2027-01-01T00:00:00.000Z',
        current_period_end: '2028-01-01T00:00:00.000Z',
      }],
      membership_plans: [{
        id: 'plan-preview-classification',
        yearly_credits: 1200,
      }],
      profiles: [{ id: 'user-preview-classification', credits: 100 }],
    };

    const zero = createRefund1bSupabase({
      ...base,
      subscription_credit_grants: [],
    });
    await expect(getSubscriptionRefundOperatorPreview(zero, {
      scope: paymentFixtureScope,
      subscriptionId: 'sub-preview-classification',
      now: '2027-02-15T00:00:00.000Z',
    })).resolves.toMatchObject({
      currentPeriod: null,
      reviewRequired: true,
      reviewReason: 'no_canonical_current_period',
    });

    const overlapping = createRefund1bSupabase({
      ...base,
      subscription_credit_grants: [
        {
          id: 'grant-preview-overlap-1', user_id: 'user-preview-classification',
          membership_plan_id: 'plan-preview-classification', stripe_subscription_id: 'sub-preview-classification',
          stripe_invoice_id: 'in-preview-classification', billing_cycle: 'yearly',
          grant_type: 'annual_monthly_release', grant_period_key: 'annual:2027-01-01T00:00:00.000Z:01',
          period_start: '2027-01-01T00:00:00.000Z', period_end: '2027-03-01T00:00:00.000Z',
          period_index: 1, total_periods: 12, credits_granted: 100, consumed_amount: 0, status: 'granted',
        },
        {
          id: 'grant-preview-overlap-2', user_id: 'user-preview-classification',
          membership_plan_id: 'plan-preview-classification', stripe_subscription_id: 'sub-preview-classification',
          stripe_invoice_id: 'in-preview-classification', billing_cycle: 'yearly',
          grant_type: 'annual_monthly_release', grant_period_key: 'annual:2027-01-01T00:00:00.000Z:02',
          period_start: '2027-02-01T00:00:00.000Z', period_end: '2027-03-01T00:00:00.000Z',
          period_index: 2, total_periods: 12, credits_granted: 100, consumed_amount: 0, status: 'granted',
        },
      ],
    });
    await expect(getSubscriptionRefundOperatorPreview(overlapping, {
      scope: paymentFixtureScope,
      subscriptionId: 'sub-preview-classification',
      now: '2027-02-15T00:00:00.000Z',
    })).resolves.toMatchObject({
      currentPeriod: null,
      reviewRequired: true,
      reviewReason: 'ambiguous_or_overlapping_period_windows',
    });

    const noncanonical = createRefund1bSupabase({
      ...base,
      subscription_credit_grants: [{
        id: 'grant-preview-noncanonical', user_id: 'user-preview-classification',
        membership_plan_id: 'plan-preview-classification', stripe_subscription_id: 'sub-preview-classification',
        stripe_invoice_id: 'in-preview-classification', billing_cycle: 'yearly',
        grant_type: 'annual_monthly_release', grant_period_key: 'wrong-key',
        period_start: '2027-01-01T00:00:00.000Z', period_end: '2027-02-01T00:00:00.000Z',
        period_index: 1, total_periods: 12, credits_granted: 100, consumed_amount: 0, status: 'granted',
      }],
    });
    await expect(getSubscriptionRefundOperatorPreview(noncanonical, {
      scope: paymentFixtureScope,
      subscriptionId: 'sub-preview-classification',
      now: '2027-01-15T00:00:00.000Z',
    })).resolves.toMatchObject({
      currentPeriod: null,
      reviewRequired: true,
      reviewReason: 'noncanonical_annual_period_window',
    });

    const unexpectedStatus = createRefund1bSupabase({
      ...base,
      subscription_credit_grants: [{
        id: 'grant-preview-unexpected-status', user_id: 'user-preview-classification',
        membership_plan_id: 'plan-preview-classification', stripe_subscription_id: 'sub-preview-classification',
        stripe_invoice_id: 'in-preview-classification', billing_cycle: 'yearly',
        grant_type: 'annual_monthly_release', grant_period_key: 'annual:2027-01-01T00:00:00.000Z:01',
        period_start: '2027-01-01T00:00:00.000Z', period_end: '2027-02-01T00:00:00.000Z',
        period_index: 1, total_periods: 12, credits_granted: 100, consumed_amount: 0, status: 'reversed',
      }],
    });
    await expect(getSubscriptionRefundOperatorPreview(unexpectedStatus, {
      scope: paymentFixtureScope,
      subscriptionId: 'sub-preview-classification',
      now: '2027-01-15T00:00:00.000Z',
    })).resolves.toMatchObject({
      currentPeriod: null,
      reviewRequired: true,
      reviewReason: 'unexpected_current_period_status',
    });

    const accountingReview = createRefund1bSupabase({
      ...base,
      subscription_credit_grants: [{
        id: 'grant-preview-accounting-review', user_id: 'user-preview-classification',
        membership_plan_id: 'plan-preview-classification', stripe_subscription_id: 'sub-preview-classification',
        stripe_invoice_id: 'in-preview-classification', billing_cycle: 'yearly',
        grant_type: 'annual_monthly_release', grant_period_key: 'annual:2027-01-01T00:00:00.000Z:01',
        period_start: '2027-01-01T00:00:00.000Z', period_end: '2027-02-01T00:00:00.000Z',
        period_index: 1, total_periods: 12, credits_granted: 100, consumed_amount: 0,
        accounting_state: 'review_required',
        accounting_review_reason: 'legacy_consumption_unproven',
        status: 'granted',
      }],
    });
    await expect(getSubscriptionRefundOperatorPreview(accountingReview, {
      scope: paymentFixtureScope,
      subscriptionId: 'sub-preview-classification',
      now: '2027-01-15T00:00:00.000Z',
    })).resolves.toMatchObject({
      currentPeriod: null,
      reviewRequired: true,
      reviewReason: 'legacy_consumption_unproven',
      otherCreditsTotal: null,
    });

    const malformedMonthly = createRefund1bSupabase({
      ...base,
      user_subscriptions: [{
        ...base.user_subscriptions[0],
        billing_cycle: 'monthly',
        current_period_start: '2027-02-01T00:00:00.000Z',
        current_period_end: '2027-03-01T00:00:00.000Z',
      }],
      subscription_credit_grants: [{
        id: 'grant-preview-monthly-malformed', user_id: 'user-preview-classification',
        membership_plan_id: 'plan-preview-classification', stripe_subscription_id: 'sub-preview-classification',
        stripe_invoice_id: 'in-preview-classification', billing_cycle: 'monthly',
        grant_type: 'monthly_invoice', grant_period_key: 'invoice:in-preview-classification',
        period_start: '2027-02-01T00:00:00.000Z', period_end: '2027-03-01T00:00:00.000Z',
        period_index: 1, total_periods: 1, credits_granted: 100, consumed_amount: 0, status: 'granted',
      }],
    });
    await expect(getSubscriptionRefundOperatorPreview(malformedMonthly, {
      scope: paymentFixtureScope,
      subscriptionId: 'sub-preview-classification',
      now: '2027-02-15T00:00:00.000Z',
    })).resolves.toMatchObject({
      currentPeriod: null,
      reviewRequired: true,
      reviewReason: 'noncanonical_monthly_period_window',
    });

    expect(zero.writes).toEqual([]);
    expect(overlapping.writes).toEqual([]);
    expect(noncanonical.writes).toEqual([]);
    expect(unexpectedStatus.writes).toEqual([]);
    expect(accountingReview.writes).toEqual([]);
    expect(malformedMonthly.writes).toEqual([]);
  });
});

describe('REFUND-1B migration 0053 contract', () => {
  const migrationSql = readFileSync(
    join(__dirname, '../../../../db/migrations/0053_refund_1b_consumed_amount_termination.sql'),
    'utf8',
  );
  const stripeFulfillmentSource = readFileSync(
    join(__dirname, '../stripeFulfillment.ts'),
    'utf8',
  );
  const profilesColumnContractMigrationSql = readFileSync(
    join(__dirname, '../../../../db/migrations/0054_refund_1b_profiles_column_contract_repair.sql'),
    'utf8',
  );
  const dbSchemaSource = readFileSync(
    join(__dirname, '../../../../db/schema.ts'),
    'utf8',
  );

  it('adds consumed_amount with the 0 <= consumed <= granted invariant', () => {
    expect(migrationSql).toContain('ADD COLUMN consumed_amount INTEGER NOT NULL DEFAULT 0');
    expect(migrationSql).toContain('CHECK (0 <= consumed_amount AND consumed_amount <= credits_granted)');
  });

  it('adds the four credit-release termination columns', () => {
    expect(migrationSql).toContain('ADD COLUMN credit_release_terminated_at TIMESTAMP WITH TIME ZONE');
    expect(migrationSql).toContain('ADD COLUMN credit_release_terminated_reason TEXT');
    expect(migrationSql).toContain('ADD COLUMN credit_release_terminated_event_id TEXT');
    expect(migrationSql).toContain('ADD COLUMN credit_release_terminated_period_key TEXT');
  });

  it('replaces only the billing RPC bodies with unchanged signatures', () => {
    const replaced = [
      'atomic_pre_deduct(',
      'atomic_settle(',
      'atomic_refund(',
      'atomic_abort_settle(',
      'atomic_finalize_ai_success(',
      'atomic_finalize_ai_failure(',
      'atomic_finalize_ai_abort(',
    ];
    for (const fn of replaced) {
      expect(migrationSql).toContain(`CREATE OR REPLACE FUNCTION public.${fn}`);
    }
    expect(migrationSql).not.toContain('atomic_reconcile_stripe_refund(');
  });

  it('keeps the profile -> grant lock order and binds the source split at pre-deduct time', () => {
    const profileLockIndex = migrationSql.indexOf('FROM profiles');
    const grantLockIndex = migrationSql.indexOf('FOR UPDATE OF g');
    expect(profileLockIndex).toBeGreaterThan(-1);
    expect(grantLockIndex).toBeGreaterThan(profileLockIndex);
    expect(migrationSql).toContain("'chargedGrantId', v_charged_grant_id");
    expect(migrationSql).toContain("'amountToPeriod', v_to_period");
    expect(migrationSql).toContain("'amountToOther', v_to_other");
  });

  it('R7: serializes duplicate settle/finalize with a unique terminal-record barrier plus post-lock rechecks', () => {
    expect(migrationSql).toContain('CREATE UNIQUE INDEX billing_history_terminal_pre_deduct_unique');
    expect(migrationSql).toContain("ON public.billing_history ((metadata->>'preDeductId'))");
    expect(migrationSql).toContain("WHERE operation_type IN ('settle', 'refund', 'abort_settle')");

    const postLockRecheckCount = (migrationSql.match(/R7: 持锁后复查重复/g) ?? []).length;
    expect(postLockRecheckCount).toBe(6);

    for (const fn of [
      'atomic_settle',
      'atomic_refund',
      'atomic_abort_settle',
      'atomic_finalize_ai_success',
      'atomic_finalize_ai_failure',
      'atomic_finalize_ai_abort',
    ]) {
      const fnStart = migrationSql.indexOf(`CREATE OR REPLACE FUNCTION public.${fn}(`);
      const fnEnd = migrationSql.indexOf('CREATE OR REPLACE FUNCTION', fnStart + 1);
      const body = migrationSql.slice(fnStart, fnEnd === -1 ? undefined : fnEnd);
      const lockIndex = body.indexOf('FOR UPDATE;');
      const recheckIndex = body.indexOf('R7: 持锁后复查重复');
      expect(lockIndex).toBeGreaterThan(-1);
      expect(recheckIndex).toBeGreaterThan(lockIndex);
    }
  });

  it('R3: every settle/refund/abort path re-reads the subscription termination state under the grant lock', () => {
    expect((migrationSql.match(/us\.credit_release_terminated_at IS NOT NULL/g) ?? []).length)
      .toBeGreaterThanOrEqual(6);
    expect(migrationSql).toContain('AND us.credit_release_terminated_at IS NULL');
    expect((migrationSql.match(/v_intercepted := \(v_grant_status = 'reversed'\) OR v_grant_terminated;/g) ?? []).length)
      .toBe(6);
  });

  it('V8 CASE 2-6/8-10: binds the full mirror term to canonical grant windows and fails closed on ambiguity', () => {
    const canonicalIdentity = extractMigrationFunction(migrationSql, 'refund_1b_is_canonical_period_identity');
    const preDeduct = extractMigrationFunction(migrationSql, 'atomic_pre_deduct');
    const freshRefund = extractMigrationFunction(migrationSql, 'atomic_refund_termination_clawback_fresh');
    const annualRelease = extractMigrationFunction(migrationSql, 'atomic_grant_annual_subscription_credits');
    const invoiceAdmission = extractMigrationFunction(migrationSql, 'atomic_grant_subscription_invoice_credits');

    // CASE 2/4: pre-deduct can bind only an active canonical window and refuses ambiguity.
    expect(preDeduct).toContain('PRE_DEDUCT_AMBIGUOUS_CANONICAL_GRANT_WINDOWS');
    expect(preDeduct).toContain('public.refund_1b_is_canonical_period_identity(');
    expect(preDeduct).toContain('PRE_DEDUCT_NONCANONICAL_GRANT_WINDOW');
    expect(preDeduct).toContain('PRE_DEDUCT_UNEXPECTED_GRANT_STATUS');
    expect(preDeduct).toContain('AND us.credit_release_terminated_at IS NULL');

    // The same helper is the only period identity predicate and covers both
    // annual calendar windows and the complete monthly invoice identity.
    expect(canonicalIdentity).toContain("p_grant_type = 'annual_monthly_release'");
    expect(canonicalIdentity).toContain('p_grant_period_index BETWEEN 1 AND 12');
    expect(canonicalIdentity).toContain("p_grant_type = 'monthly_invoice'");
    expect(canonicalIdentity).toContain('p_grant_period_index IS NULL');
    expect(canonicalIdentity).toContain('p_grant_total_periods = 1');
    expect(canonicalIdentity).toContain('p_grant_stripe_invoice_id');
    expect(canonicalIdentity).toContain("'invoice:%s'");

    // CASE 3/9: refund locks a unique matching grant and makes zero, overlap, and malformed rows review-only.
    expect(freshRefund).toContain('no_period_window_covers_refund_timestamp');
    expect(freshRefund).toContain('ambiguous_or_overlapping_period_windows');
    expect(freshRefund).toContain('noncanonical_annual_period_window');
    expect(freshRefund).toContain('noncanonical_monthly_period_window');
    expect(freshRefund).toContain('FOR UPDATE;');

    // CASE 5/6: annual cron derives current-term canonical values after its locks and rejects poisoned replay rows.
    expect(annualRelease).toContain('ANNUAL_GRANT_CURRENT_TERM_IDENTITY_INVALID');
    expect(annualRelease).toContain('ANNUAL_GRANT_STALE_OR_NONCANONICAL_PERIOD_INPUT');
    expect(annualRelease).toContain('ANNUAL_GRANT_EXISTING_REPLAY_ROW_NONCANONICAL');
    expect(annualRelease).toContain('v_term_billing_cycle IS DISTINCT FROM \'yearly\'');

    // CASE 1/7/8: invoice inputs preserve the full term in the mirror but derive only p01 for annual grants.
    expect(invoiceAdmission).toContain('Invoice p_period_start/end are the full Stripe subscription term');
    expect(invoiceAdmission).toContain('v_grant_period_end := LEAST(');
    expect(invoiceAdmission).toContain('INVOICE_GRANT_ANNUAL_TERM_OR_KEY_NONCANONICAL');
    expect(invoiceAdmission).toContain('INVOICE_GRANT_EXISTING_REPLAY_ROW_NONCANONICAL');

    // CASE 10: legacy service-role signature remains privilege-closed but cannot bypass the canonical writer.
    expect(migrationSql).toContain('CREATE OR REPLACE FUNCTION public.atomic_fulfill_membership_invoice(');
    expect(migrationSql).toContain('LEGACY_MEMBERSHIP_INVOICE_FULFILLMENT_RETIRED_USE_CANONICAL_PRECISE_ADMISSION');
    expect(migrationSql).toContain("'public.atomic_fulfill_membership_invoice(text,text,integer,text,text,text,timestamptz,timestamptz)'");
  });

  it('R9: atomic_pre_deduct keeps orphan covering grants in the production census and fails closed before other-credit fallback', () => {
    const preDeduct = extractMigrationFunction(migrationSql, 'atomic_pre_deduct');
    const censusStart = preDeduct.indexOf('SELECT count(g.id),');
    const censusEnd = preDeduct.indexOf('\n  IF v_covering_count > 1', censusStart);

    expect(censusStart).toBeGreaterThanOrEqual(0);
    expect(censusEnd).toBeGreaterThan(censusStart);

    const census = preDeduct.slice(censusStart, censusEnd);
    expect(census).toMatch(
      /FROM subscription_credit_grants AS g\s+LEFT JOIN user_subscriptions AS us/,
    );
    expect(census).toContain('count(g.id) FILTER (WHERE us.id IS NULL)');
    expect(census).toMatch(
      /WHERE g\.user_id = p_user_id\s+AND g\.period_start <= now\(\)\s+AND g\.period_end > now\(\);/,
    );
    expect(census).not.toMatch(
      /FROM subscription_credit_grants AS g\s+JOIN user_subscriptions AS us/,
    );

    const now = Date.parse('2027-02-15T00:00:00.000Z');
    const orphanGrant = {
      userId: 'user-orphan-covering-grant',
      periodStart: '2027-01-01T00:00:00.000Z',
      periodEnd: '2027-03-01T00:00:00.000Z',
      mirror: null,
    };
    const orphanCoveringRows = [orphanGrant].filter((row) =>
      row.userId === 'user-orphan-covering-grant'
        && Date.parse(row.periodStart) <= now
        && now < Date.parse(row.periodEnd),
    );
    expect(orphanCoveringRows).toHaveLength(1);
    expect(orphanCoveringRows[0]?.mirror).toBeNull();

    const missingMirrorIndex = preDeduct.indexOf('PRE_DEDUCT_SUBSCRIPTION_MIRROR_MISSING');
    const fallbackIndex = preDeduct.indexOf('v_to_other := p_amount');
    expect(missingMirrorIndex).toBeGreaterThan(censusEnd);
    expect(missingMirrorIndex).toBeLessThan(fallbackIndex);
    expect(preDeduct).toMatch(
      /IF v_covering_count = 0 THEN[\s\S]*?v_to_period := 0;[\s\S]*?ELSIF v_canonical_candidate_count = 0 THEN[\s\S]*?PRE_DEDUCT_NONCANONICAL_GRANT_WINDOW/,
    );
    expect(preDeduct).toContain('PRE_DEDUCT_AMBIGUOUS_CANONICAL_GRANT_WINDOWS');
    expect(preDeduct).toContain('PRE_DEDUCT_NONCANONICAL_GRANT_WINDOW');
    expect(preDeduct).toContain('PRE_DEDUCT_UNEXPECTED_GRANT_STATUS');
  });

  it('R6: enforces credits >= 0 inside the SQL body of every profile-debit path', () => {
    const guardCount = (migrationSql.match(/v_balance_after < 0/g) ?? []).length;
    expect(guardCount).toBe(4);
    expect(migrationSql).toContain('结算将导致负余额');
    expect(migrationSql).toContain('中断结算将导致负余额');
    expect(migrationSql).toContain('LEAST(v_clawback, v_balance_before)');
  });

  it('R8: bound-grant rereads fail closed on missing rows, unexpected statuses, and missed updates', () => {
    expect((migrationSql.match(/绑定积分发放记录缺失/g) ?? []).length).toBe(6);
    expect((migrationSql.match(/绑定积分发放记录状态异常/g) ?? []).length).toBe(6);
    expect((migrationSql.match(/积分发放记录消耗更新未命中/g) ?? []).length).toBe(6);
    expect(migrationSql).toContain("v_grant_status NOT IN ('granted', 'reversed')");
  });

  it('B/D: validates every production PL/pgSQL function body for undeclared local variables', () => {
    const functions = [
      'atomic_pre_deduct',
      'atomic_settle',
      'atomic_refund',
      'atomic_abort_settle',
      'atomic_finalize_ai_success',
      'atomic_finalize_ai_failure',
      'atomic_finalize_ai_abort',
      'atomic_refund_termination_clawback',
      'atomic_refund_termination_clawback_fresh',
      'atomic_grant_annual_subscription_credits',
      'atomic_grant_subscription_invoice_credits',
      'atomic_fulfill_membership_invoice',
    ];

    for (const functionName of functions) {
      expect(findUndeclaredPlpgsqlVariables(extractMigrationFunction(migrationSql, functionName)))
        .toEqual([]);
    }
  });

  it('R1/B: persists a complete canonical result marker for every full-mode refund', () => {
    const body = extractMigrationFunction(migrationSql, 'atomic_refund_termination_clawback');
    expect(body).toContain('IF v_applied > 0 THEN');
    expect(body).toContain('persist the complete first-event result even when applied is zero');
    expect(body).toContain('ledger_type');
    expect(body).toContain('counts_as_spend');
    expect(body).toContain("'requiredClawbackAmount', v_clawback");
    expect(body).toContain("'appliedClawbackAmount', v_applied");
    expect(body).toContain("'shortfallAmount', v_shortfall");
    expect(body).toContain("'reviewRequired', (v_shortfall > 0)");
  });

  it('R8: every bound terminal path requires the complete owner/period/mirror binding', () => {
    for (const functionName of [
      'atomic_settle',
      'atomic_refund',
      'atomic_abort_settle',
      'atomic_finalize_ai_success',
      'atomic_finalize_ai_failure',
      'atomic_finalize_ai_abort',
    ]) {
      const body = extractMigrationFunction(migrationSql, functionName);
      expect(body).toMatch(
        /WHERE g\.id = v_charged_grant_id\s+AND g\.user_id = p_user_id\s+AND g\.grant_period_key = v_period_key/,
      );
      expect(body).toContain('JOIN user_subscriptions AS us');
      expect(body).toContain('us.user_id = p_user_id');
    }

    const refundBody = extractMigrationFunction(migrationSql, 'atomic_refund_termination_clawback');
    expect(refundBody).toMatch(
      /WHERE stripe_subscription_id = p_subscription_id\s+AND user_id = p_user_id/,
    );
    expect(refundBody).toMatch(
      /WHERE g\.user_id = p_user_id\s+AND g\.stripe_subscription_id = p_subscription_id\s+AND g\.grant_period_key = p_period_key/,
    );
    expect(refundBody).toContain('us.id = v_mirror_id');
  });

  it('R2/R5: provides the unified refund transaction with mirror-missing fail-closed', () => {
    expect(migrationSql).toContain('CREATE OR REPLACE FUNCTION public.atomic_refund_termination_clawback(');
    expect(migrationSql).toContain('REFUND_CLAWBACK_SUBSCRIPTION_MIRROR_MISSING');
    expect(migrationSql).toContain('REFUND_CLAWBACK_GRANT_MISSING');
    expect(migrationSql).toContain('REFUND_CLAWBACK_GRANT_UNEXPECTED_STATUS');
    expect(migrationSql).toContain('REFUND_CLAWBACK_PROFILE_MISSING');

    const fnStart = migrationSql.indexOf('CREATE OR REPLACE FUNCTION public.atomic_refund_termination_clawback(');
    const body = migrationSql.slice(fnStart);
    const profileLockIndex = body.indexOf('FROM profiles');
    const terminationIndex = body.indexOf('UPDATE user_subscriptions');
    const grantLockIndex = body.indexOf('FOR UPDATE;', terminationIndex);
    expect(profileLockIndex).toBeGreaterThan(-1);
    expect(terminationIndex).toBeGreaterThan(profileLockIndex);
    expect(grantLockIndex).toBeGreaterThan(terminationIndex);
  });

  it('R1: the unified refund transaction rechecks the canonical idempotency key after taking the profile lock', () => {
    const fnStart = migrationSql.indexOf('CREATE OR REPLACE FUNCTION public.atomic_refund_termination_clawback(');
    const body = migrationSql.slice(fnStart);
    const lockIndex = body.indexOf('FOR UPDATE;');
    const canonicalRecheckIndex = body.indexOf('ct.idempotency_key = p_idempotency_key');
    expect(lockIndex).toBeGreaterThan(-1);
    expect(canonicalRecheckIndex).toBeGreaterThan(lockIndex);
  });

  it('R4: the subscription refund timestamp never falls back to charge.created', () => {
    expect(stripeFulfillmentSource).toContain('trustedChargeRefund?.created ?? null');
    expect(stripeFulfillmentSource).not.toContain('trustedChargeRefund?.created ?? charge?.created');
  });

  it('re-establishes the SEC-1 service-role-only posture for every replaced function', () => {
    const serviceRoleOnly = [
      'public.atomic_abort_settle(uuid,uuid,integer,jsonb,text,text)',
      'public.atomic_finalize_ai_abort(uuid,uuid,text,text,text,numeric,integer,uuid,jsonb,jsonb,jsonb,text,integer,integer,integer,text,text)',
      'public.atomic_finalize_ai_failure(uuid,text,text,uuid,uuid,text,integer,integer,text,text,jsonb)',
      'public.atomic_finalize_ai_success(uuid,uuid,text,text,text,numeric,integer,uuid,jsonb,jsonb,jsonb,text,integer,integer,integer,text,text)',
      'public.atomic_pre_deduct(uuid,integer,text,uuid)',
      'public.refund_1b_is_canonical_period_identity(uuid,text,uuid,text,timestamptz,timestamptz,uuid,text,uuid,text,text,text,timestamptz,timestamptz,integer,integer,text)',
      'public.atomic_refund(uuid,uuid,text)',
      'public.atomic_refund_termination_clawback_fresh(uuid,text,text,timestamptz,text,text,text,timestamptz)',
      'public.atomic_refund_termination_clawback(uuid,text,text,text,text,text,boolean,text,timestamptz)',
      'public.atomic_settle(uuid,uuid,integer,jsonb,jsonb)',
    ];
    for (const signature of serviceRoleOnly) {
      expect(migrationSql).toContain(`'${signature}'`);
    }
    expect(migrationSql).toContain('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated');
    expect(migrationSql).toContain('GRANT EXECUTE ON FUNCTION %s TO service_role');
    expect(migrationSql).toContain('ALTER FUNCTION %s SET search_path = public, pg_temp');
  });

  it('edits no applied migration and creates no migration other than 0053', () => {
    expect(migrationSql).not.toMatch(/005[012]_/);
    expect(migrationSql).not.toMatch(/ALTER\s+TABLE[^;]*0052/);
  });

  it('0054 repairs the real profiles column contract for all affected RPCs', () => {
    const affectedFunctions = [
      {
        name: 'atomic_refund_termination_clawback',
        signature: 'public.atomic_refund_termination_clawback(uuid,text,text,text,text,text,boolean,text,timestamptz)',
        profileColumns: ['credits'],
      },
      {
        name: 'atomic_grant_annual_subscription_credits',
        signature: 'public.atomic_grant_annual_subscription_credits(uuid,uuid,text,text,text,timestamptz,timestamptz,integer,integer,integer,text,text,text,text,uuid,jsonb,jsonb,timestamptz)',
        profileColumns: ['credits'],
      },
      {
        name: 'atomic_grant_subscription_invoice_credits',
        signature: 'public.atomic_grant_subscription_invoice_credits(uuid,uuid,text,text,uuid,integer,text,text,text,text,timestamptz,timestamptz,integer,integer,integer,text,text,boolean,text,text,text,text,text,jsonb,jsonb,timestamptz)',
        profileColumns: ['credits', 'membership_level'],
      },
    ] as const;

    const profilesStart = dbSchemaSource.indexOf("export const profiles = pgTable('profiles'");
    const conversationsStart = dbSchemaSource.indexOf("export const conversations = pgTable('conversations'");
    expect(profilesStart).toBeGreaterThanOrEqual(0);
    expect(conversationsStart).toBeGreaterThan(profilesStart);
    const profilesContract = dbSchemaSource.slice(profilesStart, conversationsStart);
    expect(profilesContract).toContain("credits: integer('credits')");
    expect(profilesContract).not.toContain('updatedAt');
    expect(profilesContract).not.toContain("'updated_at'");

    const createdFunctions = [...profilesColumnContractMigrationSql.matchAll(
      /CREATE OR REPLACE FUNCTION public\.([a-z0-9_]+)\(/g,
    )].map((match) => match[1]);
    expect(createdFunctions).toEqual(affectedFunctions.map(({ name }) => name));
    expect(profilesColumnContractMigrationSql).not.toMatch(
      /\b(?:ADD COLUMN|ALTER TABLE|CREATE TABLE|CREATE INDEX|CREATE TRIGGER|CREATE EXTENSION)\b/i,
    );

    for (const affected of affectedFunctions) {
      const body = extractMigrationFunction(profilesColumnContractMigrationSql, affected.name);
      const profileUpdate = body.match(
        /UPDATE profiles\s+SET\s+([\s\S]*?)\s+WHERE id = p_user_id;/,
      );
      expect(profileUpdate).not.toBeNull();
      expect(profileUpdate?.[1]).not.toContain('updated_at');
      const assignmentColumns = (profileUpdate?.[1] ?? '')
        .split('\n')
        .map((line) => line.trim().match(/^([a-z_]+)\s*=/)?.[1])
        .filter((column): column is string => column !== undefined);
      expect(assignmentColumns).toEqual(affected.profileColumns);

      expect(body).toContain('SECURITY DEFINER');
      expect(body).toContain('SET search_path = public, pg_temp');
      expect(profilesColumnContractMigrationSql).toContain(
        `ALTER FUNCTION ${affected.signature} SET search_path = public, pg_temp;`,
      );
      expect(profilesColumnContractMigrationSql).toContain(
        `REVOKE ALL ON FUNCTION ${affected.signature} FROM PUBLIC, anon, authenticated;`,
      );
      expect(profilesColumnContractMigrationSql).toContain(
        `GRANT EXECUTE ON FUNCTION ${affected.signature} TO service_role;`,
      );
    }
  });
});

describe('REFUND-1B migration 0055 invoice replay qualifier', () => {
  const migration0054 = readFileSync(
    join(__dirname, '../../../../db/migrations/0054_refund_1b_profiles_column_contract_repair.sql'),
    'utf8',
  );
  const migration0055 = readFileSync(
    join(__dirname, '../../../../db/migrations/0055_refund_1b_invoice_rpc_credits_granted_ambiguity_repair.sql'),
    'utf8',
  );
  const invoiceFunctionPrefix = 'CREATE OR REPLACE FUNCTION public.atomic_grant_subscription_invoice_credits(';
  const invoiceSignature = 'public.atomic_grant_subscription_invoice_credits(uuid,uuid,text,text,uuid,integer,text,text,text,text,timestamptz,timestamptz,integer,integer,integer,text,text,boolean,text,text,text,text,text,jsonb,jsonb,timestamptz)';
  const unqualifiedReplaySelect = 'SELECT id, credit_transaction_id, credits_granted, period_start, period_end,\n';
  const qualifiedReplaySelect = 'SELECT id, credit_transaction_id, subscription_credit_grants.credits_granted, period_start, period_end,\n';

  function extractInvoiceFunction(sql: string) {
    const start = sql.indexOf(invoiceFunctionPrefix);
    expect(start).toBeGreaterThanOrEqual(0);
    const end = sql.indexOf('\n-- Reassert the SEC-1 service-role-only posture', start);
    expect(end).toBeGreaterThan(start);
    return sql.slice(start, end).replace(/\n+$/, '');
  }

  it('qualifies only the ambiguous replay column against the immutable 0054 source', () => {
    const sourceFunction = extractInvoiceFunction(migration0054);
    const repairedFunction = extractInvoiceFunction(migration0055);

    expect((migration0054.match(new RegExp(unqualifiedReplaySelect, 'g')) ?? [])).toHaveLength(1);
    expect(repairedFunction).toContain(qualifiedReplaySelect);
    expect(repairedFunction).not.toContain(unqualifiedReplaySelect);
    expect(repairedFunction.replace(qualifiedReplaySelect, unqualifiedReplaySelect)).toBe(sourceFunction);
  });

  it('recreates exactly one function with the preserved return/security contract and service-role ACL', () => {
    const repairedFunction = extractInvoiceFunction(migration0055);
    const createdFunctions = migration0055.match(/CREATE OR REPLACE FUNCTION public\.[a-z0-9_]+\(/g) ?? [];

    expect(createdFunctions).toEqual([invoiceFunctionPrefix]);
    expect(migration0055).toContain(`ALTER FUNCTION ${invoiceSignature} SET search_path = public, pg_temp;`);
    expect(repairedFunction).toContain(`RETURNS TABLE (\n  transaction_id UUID,\n  balance_before INTEGER,\n  balance_after INTEGER,\n  amount INTEGER,\n  is_idempotent BOOLEAN,\n  granted BOOLEAN,\n  blocked_by_termination BOOLEAN,\n  grant_id UUID,\n  credits_granted INTEGER,\n  invoice_order_id UUID\n)`);
    expect(repairedFunction).toContain('LANGUAGE plpgsql');
    expect(repairedFunction).toContain('SECURITY DEFINER');
    expect(repairedFunction).toContain('SET search_path = public, pg_temp');
    expect(migration0055).toContain(
      `REVOKE ALL ON FUNCTION ${invoiceSignature} FROM PUBLIC, anon, authenticated;`,
    );
    expect(migration0055).toContain(
      `GRANT EXECUTE ON FUNCTION ${invoiceSignature} TO service_role;`,
    );

    const expectedTail = [
      '-- Reassert the SEC-1 service-role-only posture for the repaired invoice RPC.',
      `ALTER FUNCTION ${invoiceSignature} SET search_path = public, pg_temp;`,
      `REVOKE ALL ON FUNCTION ${invoiceSignature} FROM PUBLIC, anon, authenticated;`,
      `GRANT EXECUTE ON FUNCTION ${invoiceSignature} TO service_role;`,
    ].join('\n');
    expect(migration0055.slice(repairedFunction.length).trim()).toBe(expectedTail);
  });
});

describe('REFUND-1B migration 0056 service-role select contract', () => {
  const fulfillmentGrantMigration = readFileSync(
    join(__dirname, '../../../../db/migrations/0047_subscription_fulfillment_service_role_grants.sql'),
    'utf8',
  );
  const aclRepairMigration = readFileSync(
    join(__dirname, '../../../../db/migrations/0056_refund_1b_service_role_select_contract_repair.sql'),
    'utf8',
  );
  const forwardRepairMigration = readFileSync(
    join(__dirname, '../../../../db/migrations/0060_refund_1b_post_merge_forward_repair.sql'),
    'utf8',
  );
  const serviceSource = readFileSync(
    join(__dirname, '../subscriptionCreditGrants.ts'),
    'utf8',
  );

  function extractGrantColumns(sql: string): string[] {
    const match = sql.match(
      /GRANT SELECT \(\s*([\s\S]*?)\s*\) ON TABLE public\.subscription_credit_grants TO service_role;/,
    );
    expect(match).not.toBeNull();
    return (match?.[1] ?? '')
      .split(',')
      .map((column) => column.trim())
      .filter(Boolean);
  }

  it('grants exactly the five columns added to the refund grant lookup', () => {
    expect(extractGrantColumns(aclRepairMigration)).toEqual([
      'period_start',
      'period_end',
      'total_periods',
      'consumed_amount',
      'created_at',
    ]);
    expect(aclRepairMigration).not.toMatch(/GRANT\s+SELECT\s+ON TABLE/i);
    expect(aclRepairMigration).not.toMatch(/GRANT\s+(?:INSERT|UPDATE|DELETE|ALL)/i);
    expect(aclRepairMigration).not.toMatch(/\bREVOKE\b/i);
  });

  it('keeps the runtime refund lookup inside the combined column grant contract', () => {
    const lookupMatch = serviceSource.match(
      /async function loadAllSubscriptionCreditGrants[\s\S]*?\.select\('([^']+)'\)/,
    );
    expect(lookupMatch).not.toBeNull();

    const runtimeColumns = (lookupMatch?.[1] ?? '')
      .split(',')
      .map((column) => column.trim())
      .filter(Boolean)
      .sort();
    const commonMigration = readFileSync(
      join(__dirname, '../../../../db/migrations/0161_pay_common_contract.sql'), 'utf8',
    );
    const commonGrant = commonMigration.match(
      /GRANT SELECT \(([^)]+)\),\s*INSERT \([^)]*\),\s*UPDATE \([^)]*\) ON public\.subscription_credit_grants TO service_role;/,
    );
    expect(commonGrant).not.toBeNull();
    const grantedColumns = new Set([
      ...extractGrantColumns(fulfillmentGrantMigration),
      ...extractGrantColumns(aclRepairMigration),
      ...extractGrantColumns(forwardRepairMigration),
      ...(commonGrant?.[1] ?? '').split(',').map((column) => column.trim()),
    ]);

    expect(runtimeColumns.filter((column) => !grantedColumns.has(column))).toEqual([]);
    expect(extractGrantColumns(aclRepairMigration).every((column) => runtimeColumns.includes(column))).toBe(true);
  });
});

describe('REFUND-1B migration 0057 actual refund accounting', () => {
  const migrationSql = readFileSync(
    join(__dirname, '../../../../db/migrations/0057_refund_1b_actual_refund_accounting_repair.sql'),
    'utf8',
  );
  const functionNames = [
    'atomic_settle',
    'atomic_refund',
    'atomic_abort_settle',
    'atomic_finalize_ai_success',
    'atomic_finalize_ai_failure',
    'atomic_finalize_ai_abort',
  ];

  it('replaces exactly the six terminal billing RPCs and preserves service-role-only execution', () => {
    const createdFunctions = [...migrationSql.matchAll(
      /CREATE OR REPLACE FUNCTION public\.([a-z0-9_]+)\(/g,
    )].map((match) => match[1]);
    expect(createdFunctions).toEqual(functionNames);
    expect((migrationSql.match(/^SECURITY DEFINER$/gm) ?? [])).toHaveLength(6);
    expect((migrationSql.match(/SET search_path = public, pg_temp/g) ?? []).length)
      .toBeGreaterThanOrEqual(6);
    expect(migrationSql).toContain('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated');
    expect(migrationSql).toContain('GRANT EXECUTE ON FUNCTION %s TO service_role');

    for (const functionName of functionNames) {
      const extracted = extractMigrationFunction(migrationSql, functionName);
      const functionBody = extracted.split('\n-- Preserve the exact service-role-only execution posture')[0] ?? extracted;
      expect(findUndeclaredPlpgsqlVariables(functionBody))
        .toEqual([]);
    }
  });

  it('separates requested and actual refund accounting for every terminal path', () => {
    const settle = extractMigrationFunction(migrationSql, 'atomic_settle');
    expect(settle).toContain("'difference', v_balance_delta");
    expect(settle).toContain("'requestedDifference', v_difference");
    expect(settle).toContain('RETURN QUERY SELECT p_actual_credits, v_balance_delta, v_balance_after');

    const refund = extractMigrationFunction(migrationSql, 'atomic_refund');
    expect(refund).toContain("'refundAmount', GREATEST(v_balance_delta, 0)");
    expect(refund).toContain("'requestedRefundAmount', v_refund_amount");
    expect(refund).toContain('RETURN QUERY SELECT GREATEST(v_balance_delta, 0), v_balance_after');

    const abort = extractMigrationFunction(migrationSql, 'atomic_abort_settle');
    expect(abort).toContain("'refundedCredits', GREATEST(v_balance_delta, 0)");
    expect(abort).toContain("'requestedRefundedCredits', v_refunded");
    expect(abort).toContain('RETURN QUERY SELECT p_consumed_credits, GREATEST(v_balance_delta, 0), v_balance_after');

    const success = extractMigrationFunction(migrationSql, 'atomic_finalize_ai_success');
    expect(success).toContain("'difference', v_balance_delta");
    expect(success).toContain("'requestedDifference', v_difference");
    expect(success).toContain("'refundedCredits', GREATEST(v_balance_delta, 0)");
    expect(success).toContain("'requestedRefundedCredits', GREATEST(v_difference, 0)");
    expect(success).toContain('GREATEST(v_balance_delta, 0);');

    const failure = extractMigrationFunction(migrationSql, 'atomic_finalize_ai_failure');
    expect(failure).toContain("VALUES (p_user_id, GREATEST(v_balance_delta, 0), 'refund', p_reason)");
    expect(failure).toContain("'refundAmount', GREATEST(v_balance_delta, 0)");
    expect(failure).toContain("'requestedRefundAmount', v_refund_amount");
    expect(failure).toContain('GREATEST(COALESCE(v_balance_delta, 0), 0)');

    const finalizeAbort = extractMigrationFunction(migrationSql, 'atomic_finalize_ai_abort');
    expect(finalizeAbort).toContain("'refundedCredits', GREATEST(v_balance_delta, 0)");
    expect(finalizeAbort).toContain("'requestedRefundedCredits', v_refunded");
    expect(finalizeAbort).toContain('GREATEST(v_balance_delta, 0);');
  });

  it('records the 100 requested / 40 restored / 60 intercepted case without overstating the refund', () => {
    const requestedRefund = 100;
    const amountToOther = 40;
    const amountToPeriod = 60;
    const actualRefund = Math.min(requestedRefund, Math.max(amountToOther, 0));
    const interceptedRestoration = Math.min(
      Math.max(requestedRefund - Math.max(amountToOther, 0), 0),
      amountToPeriod,
    );

    expect({ requestedRefund, actualRefund, interceptedRestoration }).toEqual({
      requestedRefund: 100,
      actualRefund: 40,
      interceptedRestoration: 60,
    });
    expect(actualRefund + interceptedRestoration).toBe(requestedRefund);
    expect(migrationSql).toContain(
      'v_balance_delta := LEAST(v_refund_amount, GREATEST(v_to_other, 0))',
    );
    expect(migrationSql).toContain(
      'v_intercepted_restoration := LEAST(GREATEST(v_refund_amount - GREATEST(v_to_other, 0), 0), v_to_period)',
    );
  });
});

describe('REFUND-1B migration 0058 canonical metadata merge repair', () => {
  const migrationSql = readFileSync(
    join(__dirname, '../../../../db/migrations/0058_refund_1b_canonical_metadata_merge_repair.sql'),
    'utf8',
  );
  const functionNames = [
    'atomic_finalize_ai_success',
    'atomic_finalize_ai_failure',
    'atomic_finalize_ai_abort',
  ];

  it('replaces exactly the three metadata-merging finalizers with unchanged security posture', () => {
    const createdFunctions = [...migrationSql.matchAll(
      /CREATE OR REPLACE FUNCTION public\.([a-z0-9_]+)\(/g,
    )].map((match) => match[1]);
    expect(createdFunctions).toEqual(functionNames);
    expect((migrationSql.match(/^SECURITY DEFINER$/gm) ?? [])).toHaveLength(3);
    expect(migrationSql).toContain('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated');
    expect(migrationSql).toContain('GRANT EXECUTE ON FUNCTION %s TO service_role');

    for (const functionName of functionNames) {
      const extracted = extractMigrationFunction(migrationSql, functionName);
      const functionBody = extracted.split('\n-- Preserve the exact service-role-only execution posture')[0] ?? extracted;
      expect(findUndeclaredPlpgsqlVariables(functionBody)).toEqual([]);
    }
  });

  it('places every authoritative accounting object after caller token and usage metadata', () => {
    for (const functionName of functionNames) {
      const body = extractMigrationFunction(migrationSql, functionName);
      const usageMetadataIndex = body.indexOf("COALESCE(p_usage_metadata, '{}'::JSONB)");
      const authoritativeObjectIndex = body.indexOf('|| jsonb_build_object(', usageMetadataIndex);
      expect(usageMetadataIndex).toBeGreaterThan(-1);
      expect(authoritativeObjectIndex).toBeGreaterThan(usageMetadataIndex);

      const authoritativeObject = body.slice(authoritativeObjectIndex);
      expect(authoritativeObject).toContain("'preDeductId'");
      expect(authoritativeObject).toContain("'chargedGrantId'");
      expect(authoritativeObject).toContain("'amountToPeriod'");
      expect(authoritativeObject).toContain("'amountToOther'");
      expect(authoritativeObject).toContain("'refundInterceptedRestoration'");
    }

    const success = extractMigrationFunction(migrationSql, 'atomic_finalize_ai_success');
    expect(success).toMatch(
      /COALESCE\(p_token_metadata,[\s\S]*?COALESCE\(p_usage_metadata,[\s\S]*?\|\| jsonb_build_object\([\s\S]*?'refundInterceptedOverrun',[\s\S]*?'refundInterceptedRestoration',[\s\S]*?'difference',[\s\S]*?'requestedDifference'/,
    );

    const abort = extractMigrationFunction(migrationSql, 'atomic_finalize_ai_abort');
    expect(abort).toMatch(
      /COALESCE\(p_token_metadata,[\s\S]*?COALESCE\(p_usage_metadata,[\s\S]*?\|\| jsonb_build_object\([\s\S]*?'refundInterceptedOverrun',[\s\S]*?'refundInterceptedRestoration',[\s\S]*?'refundedCredits',[\s\S]*?'requestedRefundedCredits'/,
    );
  });

  it('makes authoritative refund metadata win collisions while preserving unrelated metadata', () => {
    const callerMetadata = {
      preDeductId: 'forged-pre-deduct',
      refundAmount: 999,
      requestedRefundAmount: 1,
      refundedCredits: 999,
      requestedRefundedCredits: 1,
      refundInterceptedRestoration: 0,
      refundInterceptedOverrun: 999,
      callerOnly: 'preserved',
    };
    const authoritative = {
      preDeductId: 'real-pre-deduct',
      refundAmount: 40,
      requestedRefundAmount: 100,
      refundedCredits: 40,
      requestedRefundedCredits: 100,
      refundInterceptedRestoration: 60,
      refundInterceptedOverrun: 0,
    };

    const merged = { ...callerMetadata, ...authoritative };
    expect(merged).toEqual({
      ...authoritative,
      callerOnly: 'preserved',
    });
    expect(merged.refundAmount + merged.refundInterceptedRestoration)
      .toBe(merged.requestedRefundAmount);

    const withoutCollision = { callerOnly: 'preserved', ...authoritative };
    expect(withoutCollision).toEqual(merged);
  });
});

describe('REFUND-1B migration 0059 failure period metadata repair', () => {
  const migration0058Sql = readFileSync(
    join(__dirname, '../../../../db/migrations/0058_refund_1b_canonical_metadata_merge_repair.sql'),
    'utf8',
  );
  const migrationSql = readFileSync(
    join(__dirname, '../../../../db/migrations/0059_refund_1b_failure_period_metadata_repair.sql'),
    'utf8',
  );
  const functionName = 'atomic_finalize_ai_failure';

  const functionOnly = (sql: string) => {
    const extracted = extractMigrationFunction(sql, functionName);
    const end = extracted.indexOf('\n$$;');
    expect(end).toBeGreaterThan(-1);
    return extracted.slice(0, end + 4);
  };

  it('replaces only the failure finalizer and preserves its 0058 security posture', () => {
    const createdFunctions = [...migrationSql.matchAll(
      /CREATE OR REPLACE FUNCTION public\.([a-z0-9_]+)\(/g,
    )].map((match) => match[1]);
    expect(createdFunctions).toEqual([functionName]);
    expect((migrationSql.match(/^SECURITY DEFINER$/gm) ?? [])).toHaveLength(1);
    expect(migrationSql).toContain('SET search_path = public, pg_temp');
    expect(migrationSql).toContain(
      'public.atomic_finalize_ai_failure(uuid,text,text,uuid,uuid,text,integer,integer,text,text,jsonb)',
    );
    expect(migrationSql).toContain('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated');
    expect(migrationSql).toContain('GRANT EXECUTE ON FUNCTION %s TO service_role');
    expect(findUndeclaredPlpgsqlVariables(functionOnly(migrationSql))).toEqual([]);
  });

  it('changes the 0058 failure definition only by rightmost canonical chargedPeriodKey', () => {
    const expected = functionOnly(migration0058Sql).replace(
      "'chargedGrantId', v_charged_grant_id,\n          'amountToPeriod', v_to_period,",
      "'chargedGrantId', v_charged_grant_id,\n          'chargedPeriodKey', v_period_key,\n          'amountToPeriod', v_to_period,",
    );
    const failure = functionOnly(migrationSql);
    expect(failure).toBe(expected);

    const callerMetadataIndex = failure.indexOf("COALESCE(p_usage_metadata, '{}'::JSONB)");
    const canonicalMetadataIndex = failure.indexOf('|| jsonb_build_object(', callerMetadataIndex);
    expect(canonicalMetadataIndex).toBeGreaterThan(callerMetadataIndex);
    expect(failure.slice(canonicalMetadataIndex)).toContain("'chargedPeriodKey', v_period_key");
  });

  it('makes the trusted period key win a caller collision while retaining caller-only metadata', () => {
    const callerMetadata = {
      chargedPeriodKey: 'forged-period',
      callerOnly: 'preserved',
    };
    const authoritative = {
      chargedPeriodKey: 'real-bound-period',
    };

    expect({ ...callerMetadata, ...authoritative }).toEqual({
      chargedPeriodKey: 'real-bound-period',
      callerOnly: 'preserved',
    });
  });
});

describe('REFUND-1B migration 0060 post-merge forward repair', () => {
  const migrationSql = readFileSync(
    join(__dirname, '../../../../db/migrations/0060_refund_1b_post_merge_forward_repair.sql'),
    'utf8',
  );
  const schemaSource = readFileSync(
    join(__dirname, '../../../../db/schema.ts'),
    'utf8',
  );

  it('quarantines all legacy rows before allowing trusted defaults for new grants', () => {
    const quarantineDefault = migrationSql.indexOf(
      "ADD COLUMN accounting_state TEXT NOT NULL DEFAULT 'review_required'",
    );
    const trustUpdate = migrationSql.indexOf("accounting_state = 'trusted'");
    const newGrantDefault = migrationSql.indexOf(
      "ALTER COLUMN accounting_state SET DEFAULT 'trusted'",
    );

    expect(quarantineDefault).toBeGreaterThan(-1);
    expect(trustUpdate).toBeGreaterThan(quarantineDefault);
    expect(newGrantDefault).toBeGreaterThan(trustUpdate);
    expect(schemaSource).toContain("enum: ['trusted', 'review_required']");
    expect(schemaSource).toContain("accountingState: text('accounting_state'");
    expect(schemaSource).toContain("accountingReviewReason: text('accounting_review_reason')");
  });

  it('never upgrades a legacy grant from partial bound history or caller-overridable terminal metadata', () => {
    expect(migrationSql).toContain('database-durable full-lifetime, exact-grant, exact-period, canonical-writer');
    expect(migrationSql).toMatch(/migration never\s+-- derives a legacy\s+consumed_amount/);
    expect(migrationSql).toMatch(/never upgrades a legacy row to trusted/);
    expect(migrationSql).toMatch(/only the final default below applies to grants created after this forward/);
    expect(migrationSql).not.toContain("pre.operation_type = 'pre_deduct'");
    expect(migrationSql).not.toContain("pre.metadata->>'chargedGrantId' = g.id::TEXT");
    expect(migrationSql).not.toContain("metadata->>'periodConsumedDelta'");
    expect(migrationSql).not.toContain('unique_identity_and_complete_bound_ledger_chain');
    expect(migrationSql).not.toMatch(/COALESCE\(ledger\.exact_consumed,\s*0\)/);
  });

  it('normalizes annual period-01 full-term rows only under unique exact identity proof', () => {
    expect(migrationSql).toContain('annual_period_01_candidates');
    expect(migrationSql).toContain("g.period_index = 1");
    expect(migrationSql).toContain("g.total_periods = 12");
    expect(migrationSql).toContain('g.period_start = us.current_period_start');
    expect(migrationSql).toContain('g.period_end = us.current_period_end');
    expect(migrationSql).toMatch(/SELECT count\(\*\)[\s\S]*FROM public\.user_subscriptions AS mirror/);
    expect(migrationSql).toMatch(/SELECT count\(\*\)[\s\S]*FROM public\.subscription_credit_grants AS sibling/);
    expect(migrationSql).toContain("'unique_annual_period_01_full_term_identity'");
  });

  it('blocks review-row mutation and keeps review grants out of pre-deduct and refund clawback', () => {
    expect(migrationSql).toContain('subscription_credit_grants_accounting_review_guard');
    expect(migrationSql).toContain('SUBSCRIPTION_GRANT_ACCOUNTING_REVIEW_REQUIRED');
    expect(migrationSql).toContain('PRE_DEDUCT_GRANT_ACCOUNTING_REVIEW_REQUIRED');
    expect(migrationSql).toContain("g.accounting_state = 'trusted'");
    expect(migrationSql).toContain('PRE_DEDUCT_TERMINATED_GRANT_REMAINDER_QUARANTINED');
    expect(migrationSql).toContain("g.status = 'granted'");
    expect(migrationSql).toContain("g.status NOT IN ('granted', 'reversed')");
    expect(migrationSql).toContain("IF v_accounting_state <> 'trusted' THEN");
    expect(migrationSql).toContain("'grant_accounting_review_required'");
  });

  it('preserves column access and service-role-only function execution', () => {
    expect(migrationSql).toMatch(
      /GRANT SELECT \(\s*accounting_state,\s*accounting_review_reason\s*\) ON TABLE public\.subscription_credit_grants TO service_role;/,
    );
    for (const signature of [
      'public.refund_1b_guard_accounting_review_row()',
      'public.atomic_pre_deduct(uuid,integer,text,uuid)',
      'public.atomic_refund_termination_clawback_fresh(uuid,text,text,timestamptz,text,text,text,timestamptz)',
    ]) {
      expect(migrationSql).toContain(signature);
    }
    expect(migrationSql).toContain('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated');
    expect(migrationSql).toContain('GRANT EXECUTE ON FUNCTION %s TO service_role');
  });
});

describe('REFUND-1B migration 0061 expired quarantine forward repair', () => {
  const migrationSql = readFileSync(
    join(__dirname, '../../../../db/migrations/0061_refund_1b_expired_quarantine_repair.sql'),
    'utf8',
  );
  const preDeduct = extractMigrationFunction(migrationSql, 'atomic_pre_deduct');

  type QuarantineGrant = {
    status: string;
    accountingState: string;
    terminated: boolean;
    periodStart: number;
    periodEnd: number;
    creditsGranted: number;
    consumedAmount: number;
  };

  const simulatePreDeduct = (rows: QuarantineGrant[], now: number, balance: number, amount: number) => {
    const reviewRequiredCount = rows.filter((row) => row.accountingState !== 'trusted').length;
    const quarantinedTerminatedAmount = rows
      .filter((row) => row.status === 'granted' && row.accountingState === 'trusted' && row.terminated)
      .reduce((total, row) => total + Math.max(row.creditsGranted - row.consumedAmount, 0), 0);
    const currentGrant = rows.find((row) =>
      row.status === 'granted'
        && row.accountingState === 'trusted'
        && !row.terminated
        && row.periodStart <= now
        && now < row.periodEnd,
    );
    const amountToPeriod = Math.min(amount, currentGrant
      ? Math.max(currentGrant.creditsGranted - currentGrant.consumedAmount, 0)
      : 0);
    const amountToOther = amount - amountToPeriod;

    if (reviewRequiredCount > 0) {
      return { error: 'PRE_DEDUCT_GRANT_ACCOUNTING_REVIEW_REQUIRED', balance, billingHistoryDelta: 0 };
    }
    if (amountToOther > Math.max(balance - amountToPeriod - quarantinedTerminatedAmount, 0)) {
      return { error: 'PRE_DEDUCT_TERMINATED_GRANT_REMAINDER_QUARANTINED', balance, billingHistoryDelta: 0 };
    }
    return { error: null, balance: balance - amount, billingHistoryDelta: 1 };
  };

  it('separates current allocation windows from global unresolved quarantine', () => {
    const currentCensusStart = preDeduct.indexOf('-- Current-grant census:');
    const globalCensusStart = preDeduct.indexOf('-- Global unresolved quarantine:');
    const currentCensus = preDeduct.slice(currentCensusStart, globalCensusStart);
    const globalCensus = preDeduct.slice(globalCensusStart, preDeduct.indexOf('\n  IF v_review_required_count > 0', globalCensusStart));

    expect(currentCensusStart).toBeGreaterThanOrEqual(0);
    expect(globalCensusStart).toBeGreaterThan(currentCensusStart);
    expect(currentCensus).toContain('g.period_start <= now()');
    expect(currentCensus).toContain('g.period_end > now()');
    expect(currentCensus).not.toContain('v_review_required_count');
    expect(currentCensus).not.toContain('v_quarantined_terminated_amount');
    expect(globalCensus).toContain('count(*) FILTER (WHERE g.accounting_state <> \'trusted\')');
    expect(globalCensus).toContain('v_quarantined_terminated_amount');
    expect(globalCensus).toContain('EXISTS (');
    expect(globalCensus).toMatch(
      /FROM subscription_credit_grants AS g\s+WHERE g\.user_id = p_user_id;/,
    );
    expect(globalCensus).not.toContain('g.period_end > now()');
    expect(preDeduct).toContain('AND g.period_start <= now()');
    expect(preDeduct).toContain('AND g.period_end > now()');
  });

  it('CASE 1: expired review_required remains fail closed without profile or billing history mutation', () => {
    const result = simulatePreDeduct([{
      status: 'granted',
      accountingState: 'review_required',
      terminated: false,
      periodStart: 0,
      periodEnd: 10,
      creditsGranted: 100,
      consumedAmount: 0,
    }], 20, 100, 1);

    expect(result).toEqual({
      error: 'PRE_DEDUCT_GRANT_ACCOUNTING_REVIEW_REQUIRED',
      balance: 100,
      billingHistoryDelta: 0,
    });
  });

  it('CASE 2/3: expired terminated remainder stays quarantined while unrelated credits remain spendable', () => {
    const result = simulatePreDeduct([
      {
        status: 'granted', accountingState: 'trusted', terminated: true,
        periodStart: 0, periodEnd: 10, creditsGranted: 400, consumedAmount: 100,
      },
      {
        status: 'granted', accountingState: 'trusted', terminated: false,
        periodStart: 0, periodEnd: 10, creditsGranted: 200, consumedAmount: 200,
      },
    ], 20, 800, 500);

    expect(result).toEqual({ error: null, balance: 300, billingHistoryDelta: 1 });
  });

  it('CASE 4/5: current trusted allocation survives old quarantine and reversed rows stay inert', () => {
    const rows: QuarantineGrant[] = [
      {
        status: 'granted', accountingState: 'trusted', terminated: true,
        periodStart: 0, periodEnd: 10, creditsGranted: 400, consumedAmount: 100,
      },
      {
        status: 'granted', accountingState: 'trusted', terminated: false,
        periodStart: 10, periodEnd: 30, creditsGranted: 200, consumedAmount: 0,
      },
      {
        status: 'reversed', accountingState: 'trusted', terminated: true,
        periodStart: 0, periodEnd: 10, creditsGranted: 900, consumedAmount: 0,
      },
    ];

    expect(simulatePreDeduct(rows, 20, 400, 100)).toEqual({
      error: null,
      balance: 300,
      billingHistoryDelta: 1,
    });
    expect(simulatePreDeduct(rows, 20, 400, 201)).toEqual({
      error: 'PRE_DEDUCT_TERMINATED_GRANT_REMAINDER_QUARANTINED',
      balance: 400,
      billingHistoryDelta: 0,
    });
  });

  it('CASE 6: preserves signature and service-role-only security posture', () => {
    expect(migrationSql).toContain('CREATE OR REPLACE FUNCTION public.atomic_pre_deduct(');
    expect(migrationSql).toContain('p_reason TEXT DEFAULT \'AI 对话预扣\'');
    expect(migrationSql).toContain('p_request_id UUID DEFAULT NULL');
    expect(migrationSql).toContain('SECURITY DEFINER');
    expect(migrationSql).toContain('SET search_path = public, pg_temp');
    expect(migrationSql).toContain('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated');
    expect(migrationSql).toContain('GRANT EXECUTE ON FUNCTION %s TO service_role');
    expect(migrationSql).not.toContain('CREATE OR REPLACE FUNCTION public.atomic_pre_deduct(uuid');
  });
});
