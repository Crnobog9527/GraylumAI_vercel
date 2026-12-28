import { TRPCError } from '@trpc/server';
import { describe, expect, it, vi } from 'vitest';
import { logger } from '../lib/logger';
import { ACTUAL_LEDGER_FILTERS, creditsRouter, isHiddenFromCreditRecords, isReservationLedgerRow } from './credits';

function createProfileSupabase(role: 'user' | 'admin', credits = 123) {
  return {
    from(table: string) {
      if (table !== 'profiles') {
        throw new Error(`Unexpected user-scoped table ${table}`);
      }

      let selection = '';

      return {
        select(value: string) {
          selection = value;
          return this;
        },
        eq() {
          return this;
        },
        single() {
          if (selection === 'credits') {
            return Promise.resolve({
              data: { credits },
              error: null,
            });
          }

          return Promise.resolve({
            data: {
              id: `${role}-1`,
              role,
              status: 'active',
              nickname: role,
              email: `${role}@example.com`,
              credits,
            },
            error: null,
          });
        },
      };
    },
  };
}

function createBalanceSupabase(options: {
  credits?: unknown;
  data?: Record<string, unknown> | null;
  error?: { code?: string; message?: string } | null;
  thrown?: unknown;
} = {}) {
  return {
    from(table: string) {
      if (table !== 'profiles') {
        throw new Error(`Unexpected balance table ${table}`);
      }

      let selection = '';
      return {
        select(value: string) {
          selection = value;
          return this;
        },
        eq() {
          return this;
        },
        single() {
          if (selection !== 'credits') {
            return Promise.resolve({
              data: {
                id: 'user-1',
                role: 'user',
                status: 'active',
                nickname: 'User',
                email: 'user@example.com',
                credits: 123,
                membership_level: 'free',
                created_at: '2026-07-19T00:00:00.000Z',
              },
              error: null,
            });
          }
          if (options.thrown !== undefined) {
            return Promise.reject(options.thrown);
          }

          const data = 'data' in options
            ? options.data
            : { credits: 'credits' in options ? options.credits : 123 };
          return Promise.resolve({
            data,
            error: options.error ?? null,
          });
        },
      };
    },
  };
}

function createCreditTransactionsSupabase(
  rows: Array<Record<string, unknown>> = [],
  error: Record<string, unknown> | null = null,
  filters: string[] = [],
) {
  const result = Promise.resolve({
    data: error ? null : rows,
    error,
    count: error ? null : rows.length,
  });

  return {
    from(table: string) {
      if (table !== 'credit_transactions') {
        throw new Error(`Unexpected table ${table}`);
      }

      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        order() {
          return this;
        },
        limit() {
          return this;
        },
        lt() {
          return this;
        },
        gte() {
          return this;
        },
        lte() {
          return this;
        },
        or(filter: string) {
          filters.push(filter);
          return this;
        },
        then: result.then.bind(result),
        catch: result.catch.bind(result),
        finally: result.finally.bind(result),
      };
    },
  };
}

function createCreditsCaller(args: {
  role?: 'user' | 'admin';
  supabase?: any;
  supabaseAdmin?: any;
}) {
  const role = args.role ?? 'user';
  const userScopedSupabase = args.supabase ?? createProfileSupabase(role);

  return creditsRouter.createCaller({
    headers: new Headers(),
    user: {
      id: `${role}-1`,
      email: `${role}@example.com`,
      app_metadata: { provider: 'email' },
      user_metadata: { email_verified: true },
    },
    isEmailVerified: true,
    authProvider: 'email',
    supabase: userScopedSupabase,
    supabaseAuth: userScopedSupabase,
    supabasePublic: {},
    supabaseAdmin: args.supabaseAdmin ?? { rpc: async () => ({ data: { reserved: 0, freeV2: false } }) },
    hasSupabaseAdminPrivileges: true,
  } as any);
}

describe('creditsRouter permissions', () => {
  it('does not expose balance writes that bypass the credit ledger function', () => {
    const procedures = Object.keys(creditsRouter._def.procedures);
    for (const name of ['addCredits', 'deductCredits', 'checkSufficientCredits']) {
      expect(procedures).not.toContain(name);
    }
  });

  it.each([true, false])('returns spendable credits separately from report credits (free=%s)', async freeV2 => {
    const rpc = vi.fn(async () => ({ data: { reserved: 1000, available: 0, freeV2 } }));
    const caller = createCreditsCaller({ supabase: createBalanceSupabase({ credits: 1000 }), supabaseAdmin: { rpc } });
    expect(await caller.getBalance()).toMatchObject({ credits: 0, reservedReportCredits: 1000,
      ...(freeV2 ? { freeV2: true } : {}) });
    expect(rpc).toHaveBeenCalledWith('credit_display', { p_actor_id: 'user-1' });
  });

  it('does not present the raw balance when the split is unreadable', async () => {
    const caller = createCreditsCaller({ supabaseAdmin: { rpc: async () => ({ error: { code: '42501' } }) } });
    await expect(caller.getBalance()).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
  });

  it('allows ordinary users to read their balance', async () => {
    const caller = createCreditsCaller({ role: 'user' });

    await expect(caller.getBalance()).resolves.toMatchObject({
      credits: 123,
    });
  });

  it('preserves a real zero balance as a successful ready value', async () => {
    const caller = createCreditsCaller({
      supabase: createBalanceSupabase({ credits: 0 }),
    });

    await expect(caller.getBalance()).resolves.toMatchObject({ credits: 0 });
  });

  it.each([
    ['query error', createBalanceSupabase({ error: { code: '42501', message: 'private database detail' } })],
    ['profile missing', createBalanceSupabase({ data: null })],
    ['null balance', createBalanceSupabase({ credits: null })],
    ['undefined balance', createBalanceSupabase({ credits: undefined })],
    ['string balance', createBalanceSupabase({ credits: '0' })],
    ['NaN balance', createBalanceSupabase({ credits: Number.NaN })],
    ['infinite balance', createBalanceSupabase({ credits: Number.POSITIVE_INFINITY })],
    ['fractional balance', createBalanceSupabase({ credits: 1.5 })],
    ['negative balance', createBalanceSupabase({ credits: -1 })],
    ['thrown network failure', createBalanceSupabase({ thrown: new TypeError('private network detail') })],
  ])('returns a safe unavailable error for %s', async (_name, supabase) => {
    const caller = createCreditsCaller({ supabase });

    const error = await caller.getBalance().catch((caught) => caught as TRPCError);
    expect(error).toMatchObject<Partial<TRPCError>>({
      code: 'SERVICE_UNAVAILABLE',
      message: '余额暂时无法验证，请稍后重试',
    });
    expect(error.message).not.toMatch(/private database detail|private network detail/);
  });

  it('allows ordinary users to read their credit transactions', async () => {
    const supabase = {
      from(table: string) {
        if (table === 'profiles') {
          return createProfileSupabase('user').from(table);
        }
        return createCreditTransactionsSupabase([
          {
            id: 'txn-1',
            amount: -5,
            type: 'deduction',
            description: 'AI 对话消费',
            created_at: '2026-05-09T00:00:00.000Z',
          },
          {
            id: 'txn-2',
            amount: -20,
            type: 'deduction',
            description: 'Stripe refund credit clawback [refund:re_test]',
            idempotency_key: 'stripe_refund:re_test',
            created_at: '2026-05-10T00:00:00.000Z',
          },
        ]).from(table);
      },
    };
    const caller = createCreditsCaller({ role: 'user', supabase });

    await expect(caller.getCreditTransactions({ limit: 20 })).resolves.toMatchObject({
      items: [
        {
          id: 'txn-1',
          amount: -5,
          type: 'deduction',
          ledger_type: 'spend',
          counts_as_spend: true,
        },
        {
          id: 'txn-2',
          amount: -20,
          type: 'deduction',
          ledger_type: 'refund_clawback',
          counts_as_spend: false,
        },
      ],
      totalCount: 2,
    });
  });

  const summaryRow = {
    totalEarned: 100,
    totalSpent: 50,
    transactionCount: 7,
    byType: { purchase: { count: 1, amount: 100 }, consumption: { count: 2, amount: -50 } },
    byLedgerType: { grant: { count: 1, amount: 100 }, spend: { count: 2, amount: -50 } },
  };
  function summaryAdmin(result: { data: unknown; error: unknown }, calls: Array<{ name: string; args: Record<string, unknown> }> = []) {
    return {
      from(table: string) { throw new Error(`the summary must not read ${table} row by row`); },
      rpc(name: string, args: Record<string, unknown>) { calls.push({ name, args }); return Promise.resolve(result); },
    };
  }

  it('returns the totals summed in the database, for the calendar month in UTC', async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const caller = createCreditsCaller({ role: 'user', supabaseAdmin: summaryAdmin({ data: summaryRow, error: null }, calls) });
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-18T09:30:00.000Z'));
    try {
      await expect(caller.getCreditsSummary({ period: 'month' })).resolves.toEqual(summaryRow);
      await expect(caller.getCreditsSummary({ period: 'all' })).resolves.toEqual(summaryRow);
      await caller.getCreditsSummary({ period: 'week' });
      await caller.getCreditsSummary({ period: 'year' });
    } finally {
      vi.useRealTimers();
    }
    // The signed-in account's own id, never an id from the request; "month" is not the last 30 days.
    expect(calls).toEqual([
      { name: 'usage_credit_summary_for_user', args: { p_user_id: 'user-1', p_from: '2026-11-01T00:00:00.000Z' } },
      { name: 'usage_credit_summary_for_user', args: { p_user_id: 'user-1', p_from: null } },
      { name: 'usage_credit_summary_for_user', args: { p_user_id: 'user-1', p_from: '2026-11-11T09:30:00.000Z' } },
      { name: 'usage_credit_summary_for_user', args: { p_user_id: 'user-1', p_from: '2025-11-18T09:30:00.000Z' } },
    ]);
  });

  it.each([
    ['the database read fails', { data: null, error: { code: '57014', message: 'private timeout detail for user@example.com' } }, '57014'],
    ['the result is not a summary', { data: { totalSpent: 'many' }, error: null }, null],
  ])('reports the summary as unavailable instead of fabricated zeros when %s', async (_name, result, code) => {
    const logSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const caller = createCreditsCaller({ role: 'user', supabaseAdmin: summaryAdmin(result) });

    await expect(caller.getCreditsSummary({ period: 'month' })).rejects.toMatchObject<Partial<TRPCError>>({
      code: 'SERVICE_UNAVAILABLE',
      message: '积分汇总暂时无法读取，请稍后重试',
    });
    expect(logSpy).toHaveBeenCalledWith('billing', 'credits_summary_query_failed', { code });
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain('user@example.com');
    logSpy.mockRestore();
  });
});

describe('积分记录只列实际变动（Owner 2026-10-25）', () => {
  const rows: Array<[Record<string, string | null>, boolean]> = [
    [{ ledger_type: 'adjustment', reason_code: 'bill2_reserve' }, true],
    [{ ledger_type: 'adjustment', reason_code: 'bill2_release' }, true],
    [{ ledger_type: 'adjustment', reason_code: 'bill2_compensation' }, false],
    [{ ledger_type: 'adjustment', reason_code: 'dispute_freeze' }, false],
    [{ ledger_type: 'adjustment', reason_code: 'dispute_withdraw' }, false],
    [{ ledger_type: 'adjustment', reason_code: 'admin_adjustment' }, false],
    [{ ledger_type: 'adjustment', reason_code: null }, false],
    [{ ledger_type: 'spend', reason_code: 'bill2_spend' }, false],
    [{ ledger_type: 'spend', reason_code: 'bill2_reserve' }, false],
    [{ ledger_type: 'grant', reason_code: 'topup_purchase' }, false],
    [{ ledger_type: 'refund_clawback', reason_code: 'refund_clawback' }, false],
    [{ ledger_type: null, reason_code: 'bill2_release' }, false],
  ];
  it.each(rows)('hides only the paired pre-call reservation rows: %o → hidden %s', (row, hidden) => {
    expect(isReservationLedgerRow(row)).toBe(hidden);
  });

  const amountRows: Array<[Record<string, string | number | null>, boolean]> = [
    [{ ledger_type: 'spend', reason_code: 'bill2_spend', amount: 0 }, true],
    [{ ledger_type: 'spend', reason_code: 'bill2_spend', amount: '0' }, true],
    [{ ledger_type: 'spend', reason_code: 'bill2_spend', amount: -1 }, false],
    [{ ledger_type: 'spend', reason_code: 'bill2_spend', amount: -0.5 }, false],
    [{ ledger_type: 'adjustment', reason_code: 'opening_grant_ineligible', amount: 0 }, false],
    [{ ledger_type: 'grant', reason_code: 'bonus_grant', amount: 0 }, false],
    [{ ledger_type: 'spend', reason_code: 'bill2_spend', amount: null }, false],
    [{ ledger_type: 'adjustment', reason_code: 'bill2_reserve', amount: -12 }, true],
  ];
  it.each(amountRows)('hides zero-credit spend rows only: %o → hidden %s', (row, hidden) => {
    expect(isHiddenFromCreditRecords(row)).toBe(hidden);
  });

  it('actualOnly lists carry no running balance, because the ledger balance includes reservations the list hides', async () => {
    const row = { id: 't1', user_id: 'user-1', type: 'deduction', ledger_type: 'spend', amount: -2, balance_after: 6393, created_at: '2026-10-25T04:00:00Z' };
    const supabase = { from(table: string) {
      return table === 'profiles' ? createProfileSupabase('user').from(table) : createCreditTransactionsSupabase([row], null, []).from(table);
    } };
    const caller = createCreditsCaller({ role: 'user', supabase });
    expect((await caller.getCreditTransactions({ limit: 50, actualOnly: true })).items[0].balance_after).toBeNull();
    expect((await caller.getCreditTransactions({ limit: 50 })).items[0].balance_after).toBe(6393);
  });

  it('shows the complete spend for each reply under its search receipt, retaining raw ledger rows', async () => {
    const spend = (turn: string, part: string, amount: number) => ({
      id: turn + part, source_type: 'ai_task', source_id: turn, ledger_type: 'spend', amount,
      idempotency_key: 'turn:' + turn + part + ':spend', created_at: '2026-12-18T06:51:31Z',
    });
    const rows = [spend('3', ':part4', -12), spend('3', '', -1), spend('3', ':part2', -30), spend('3', ':part3', -30),
      spend('1', ':part2', -30), spend('1', ':part3', -24), spend('1', '', -1), { ...spend('1', '', 10), id: 'grant', ledger_type: 'grant' }];
    const supabase = { from(table: string) {
      return table === 'profiles' ? createProfileSupabase('user').from(table) : createCreditTransactionsSupabase(rows).from(table);
    } };
    const caller = createCreditsCaller({ role: 'user', supabase });
    const result = await caller.getCreditTransactions({ actualOnly: true, byReply: true });
    expect(result.items.map(row => [row.id, row.amount])).toEqual([['3', -73], ['1', -55], ['grant', 10]]);
    expect((await caller.getCreditTransactions({ actualOnly: true })).items).toHaveLength(8);
    const split = await caller.getCreditTransactions({ limit: 2, actualOnly: true, byReply: true });
    expect(split.items).toEqual(result.items);
    expect(split.hasNextPage).toBe(false);
    expect(rows[1]?.amount).toBe(-1);
  });

  it('filters in the database only when asked, so the page and its count are after filtering', async () => {
    const filters: string[] = [];
    const supabase = { from(table: string) {
      return table === 'profiles' ? createProfileSupabase('user').from(table) : createCreditTransactionsSupabase([], null, filters).from(table);
    } };
    const caller = createCreditsCaller({ role: 'user', supabase });
    await caller.getCreditTransactions({ limit: 50 });
    expect(filters).toEqual([]);
    await caller.getCreditTransactions({ limit: 50, actualOnly: true });
    expect(filters).toEqual([...ACTUAL_LEDGER_FILTERS]);
    // The database conditions are the exact opposite of the two predicates, keeping rows whose fields are empty.
    expect(ACTUAL_LEDGER_FILTERS).toEqual([
      'ledger_type.is.null,ledger_type.neq.adjustment,reason_code.is.null,reason_code.not.in.(bill2_reserve,bill2_release)',
      'ledger_type.is.null,ledger_type.neq.spend,amount.neq.0',
    ]);
  });
});
