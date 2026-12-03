import { beforeEach, describe, expect, it, vi } from 'vitest';

const loggerError = vi.hoisted(() => vi.fn());
vi.mock('../lib/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/logger')>();
  return { ...actual, logger: { ...actual.logger, error: loggerError } };
});

import { adminRouter } from './admin';

type Call = { table: string; op: string; args: unknown[] };

function createRecordingSupabase(options: { activityInsertError?: { code: string } } = {}) {
  const calls: Call[] = [];
  const rows: Record<string, unknown> = {
    profiles: [{ id: 'u1', email: 'u1@example.com', nickname: 'U1', status: 'active', role: 'user' }],
    credit_transactions: [{ id: 't1', user_id: 'u1', amount: 5, type: 'addition' }],
    user_activity_logs: [{ id: 'l1', action: 'x' }],
  };
  const from = (table: string) => {
    let op = 'select';
    const builder: Record<string, unknown> = {};
    for (const method of ['select', 'eq', 'in', 'or', 'order', 'range', 'limit', 'update', 'insert']) {
      builder[method] = (...args: unknown[]) => {
        calls.push({ table, op: method, args });
        if (method === 'update' || method === 'insert') op = method;
        return builder;
      };
    }
    const result = () => {
      if (table === 'user_activity_logs' && op === 'insert') {
        return { data: null, error: options.activityInsertError ?? null };
      }
      const data = rows[table] ?? [];
      return { data, error: null, count: Array.isArray(data) ? data.length : 1 };
    };
    builder.single = async () => {
      const value = result();
      return { ...value, data: Array.isArray(value.data) ? value.data[0] : value.data };
    };
    builder.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
      Promise.resolve(result()).then(resolve, reject);
    return builder;
  };
  // getUserDetails counts usage through two database functions (services/usageStats.ts); they select no columns.
  const rpc = async (name: string) => ({ error: null, data: name === 'usage_stats_for_user' ? { conversations: 0, messages: 0, usageDays: 0 }
    : { totalEarned: 0, totalSpent: 0, transactionCount: 0, byType: {}, byLedgerType: {} } });
  return { supabase: { from, rpc }, calls };
}

// The parametrised cases pick a procedure by name.
type ByName = Record<string, (input: unknown) => Promise<unknown>>;
const SELF_ID = 'abcdef22-2222-4222-8222-2222222222ab';

function createCaller(adminSupabase: unknown, adminId = 'admin-user') {
  const profile = { id: adminId, role: 'admin', status: 'active', nickname: 'A', email: 'a@example.com' };
  const userScoped = {
    from: () => ({ select() { return this; }, eq() { return this; }, single: async () => ({ data: profile, error: null }) }),
  };
  return adminRouter.createCaller({
    headers: new Headers(),
    user: { id: adminId, email: 'a@example.com', app_metadata: {}, user_metadata: {} },
    isEmailVerified: true,
    authProvider: 'email',
    supabase: userScoped,
    supabaseAuth: userScoped,
    supabasePublic: {},
    supabaseAdmin: adminSupabase,
    hasSupabaseAdminPrivileges: true,
  } as unknown as Parameters<typeof adminRouter.createCaller>[0]);
}

const selectedColumns = (calls: Call[], table: string) =>
  calls.filter((call) => call.table === table && call.op === 'select').map((call) => call.args[0]);

describe('admin user access projections (0144 column grants)', () => {
  beforeEach(() => loggerError.mockClear());

  it('never selects wildcard or unrecorded login columns for users, details, transactions and logs', async () => {
    const { supabase, calls } = createRecordingSupabase();
    const caller = createCaller(supabase);

    const list = await caller.getAllUsers({ limit: 20, offset: 0 });
    const details = await caller.getUserDetails({ userId: '11111111-1111-4111-8111-111111111111' });
    await caller.getAllTransactions({ limit: 20, offset: 0 });
    await caller.getUserActivityLogs({ limit: 20, offset: 0 });

    for (const table of ['profiles', 'credit_transactions', 'user_activity_logs']) {
      for (const columns of selectedColumns(calls, table)) {
        expect(typeof columns).toBe('string');
        expect(columns).not.toMatch(/(^|[\s,(])\*/);
        expect(columns).not.toMatch(/last_login_at|last_ip|source_id|source_refund_id|bill2_run_id/);
      }
    }
    expect(selectedColumns(calls, 'user_activity_logs')).toContainEqual(
      expect.stringContaining('user:profiles!user_id(id, email, nickname, avatar_url)'),
    );
    const unrecorded = { last_login_at: null, last_ip: null, login_record_status: 'unrecorded' };
    expect(list.users[0]).toMatchObject(unrecorded);
    expect(details.profile).toMatchObject({ id: 'u1', ...unrecorded });
  });

  it.each([
    ['updateUserStatus', { status: 'disabled' as const }, { status: 'disabled' }, 'status_change'],
    ['updateUserRole', { role: 'admin' as const }, { role: 'admin' }, 'role_change'],
  ])('%s writes only the managed column and records the audit entry', async (name, input, update, actionType) => {
    const { supabase, calls } = createRecordingSupabase();
    const caller = createCaller(supabase) as unknown as ByName;

    await expect(caller[name]({ userId: '11111111-1111-4111-8111-111111111111', ...input }))
      .resolves.toMatchObject({ auditRecorded: true });

    expect(calls.filter((call) => call.op === 'update').map((call) => call.args[0])).toEqual([update]);
    const insert = calls.find((call) => call.table === 'user_activity_logs' && call.op === 'insert');
    expect(insert?.args[0]).toMatchObject({ admin_id: 'admin-user', action_type: actionType });
    expect(Object.keys(insert?.args[0] as object).sort()).toEqual(
      ['action', 'action_type', 'admin_id', 'details', 'user_id'],
    );
    expect(loggerError).not.toHaveBeenCalled();
  });

  it.each([
    ['updateUserStatus', { status: 'banned' as const }, '不能禁用或封禁自己的账号'],
    ['updateUserStatus', { status: 'disabled' as const }, '不能禁用或封禁自己的账号'],
    ['updateUserRole', { role: 'user' as const }, '不能取消自己的管理员身份'],
  ])('%s refuses an admin locking themselves out and writes nothing', async (name, input, message) => {
    // The same id in another letter case is the same account to the database, so it is refused as well.
    for (const userId of [SELF_ID, SELF_ID.toUpperCase()]) {
      const { supabase, calls } = createRecordingSupabase();
      const caller = createCaller(supabase, SELF_ID) as unknown as ByName;

      await expect(caller[name]({ userId, ...input })).rejects.toMatchObject({
        code: 'BAD_REQUEST', message: expect.stringContaining(message),
      });
      expect(calls.filter((call) => call.op === 'update' || call.op === 'insert')).toEqual([]);
    }
  });

  it.each([
    ['updateUserStatus', { status: 'active' as const }],
    ['updateUserRole', { role: 'admin' as const }],
  ])('%s still lets an admin keep their own access', async (name, input) => {
    const { supabase, calls } = createRecordingSupabase();
    const caller = createCaller(supabase, SELF_ID) as unknown as ByName;

    await expect(caller[name]({ userId: SELF_ID, ...input })).resolves.toMatchObject({ auditRecorded: true });
    expect(calls.filter((call) => call.op === 'update')).toHaveLength(1);
  });

  it('keeps the completed admin action and logs a failed audit write without retrying it', async () => {
    const { supabase, calls } = createRecordingSupabase({ activityInsertError: { code: '42501' } });
    const caller = createCaller(supabase);

    await expect(caller.updateUserStatus({
      userId: '11111111-1111-4111-8111-111111111111', status: 'banned',
    })).resolves.toMatchObject({ id: 'u1', auditRecorded: false });

    expect(calls.filter((call) => call.op === 'update')).toHaveLength(1);
    expect(calls.filter((call) => call.op === 'insert')).toHaveLength(1);
    expect(loggerError).toHaveBeenCalledWith('security', 'admin_activity_log_write_failed', {
      actionType: 'status_change', code: '42501',
    });
  });

  it('reports a thrown audit write as not recorded instead of failing the completed action', async () => {
    const { supabase } = createRecordingSupabase();
    const from = supabase.from;
    supabase.from = (table: string) => {
      const builder = from(table) as Record<string, unknown>;
      if (table === 'user_activity_logs') builder.insert = () => { throw new TypeError('network down'); };
      return builder;
    };
    const caller = createCaller(supabase);

    await expect(caller.updateUserRole({
      userId: '11111111-1111-4111-8111-111111111111', role: 'user',
    })).resolves.toMatchObject({ auditRecorded: false });
    expect(loggerError).toHaveBeenCalledWith('security', 'admin_activity_log_write_failed', {
      actionType: 'role_change', code: 'thrown',
    });
  });
});
