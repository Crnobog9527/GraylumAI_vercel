/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import { adminRouter } from './admin';

// BILL-ACTUAL (Owner 2026-12-09): the admin card «每轮最多透支积分（Graylum 承担）» — read, save, who may save, range, audit.
type Profile = { id: string; role: string; status: string; is_deleted: string; nickname: string };
const ADMIN: Profile = { id: '00000000-0000-4000-8000-0000000000a1', role: 'admin', status: 'active', is_deleted: 'false', nickname: 'Fixture' };

function fixture(options: { profile?: Profile; stored?: { value: unknown } | null; upsertError?: { code: string } | null } = {}) {
  const profile = options.profile ?? ADMIN;
  const upsert = vi.fn<(row: unknown, opts: unknown) => Promise<{ error: { code: string } | null }>>(
    async () => ({ error: options.upsertError ?? null }));
  const audit = vi.fn<(row: unknown) => Promise<{ error: null }>>(async () => ({ error: null }));
  const stored = options.stored === undefined ? { value: 10 } : options.stored;
  const client = {
    from(table: string) {
      if (table === 'profiles') return { select() { return this; }, eq() { return this; }, single: async () => ({ data: profile, error: null }) };
      if (table === 'system_settings') return { upsert, select() { return this; }, eq() { return this; },
        maybeSingle: async () => ({ data: stored, error: null }) };
      if (table === 'user_activity_logs') return { insert: audit };
      throw new Error(`Unexpected table ${table}`);
    },
  };
  const caller = adminRouter.createCaller({
    headers: new Headers(), user: { id: profile.id }, isEmailVerified: true, authProvider: 'email',
    hasSupabaseAdminPrivileges: true, supabase: client, supabasePublic: client, supabaseAdmin: client,
  } as unknown as Parameters<typeof adminRouter.createCaller>[0]);
  return { caller, upsert, audit };
}

describe('admin.getOverdraftCredits', () => {
  it('shows the saved value, or the 10 a turn uses when none (or none usable) is saved', async () => {
    await expect(fixture({ stored: { value: 25 } }).caller.getOverdraftCredits())
      .resolves.toEqual({ overdraftCredits: 25, source: 'configured', defaultCredits: 10, maxCredits: 100 });
    await expect(fixture({ stored: null }).caller.getOverdraftCredits()).resolves.toMatchObject({ overdraftCredits: 10, source: 'default' });
    await expect(fixture({ stored: { value: 500 } }).caller.getOverdraftCredits()).resolves.toMatchObject({ overdraftCredits: 10, source: 'invalid' });
  });

  it('refuses a non-admin', async () => {
    await expect(fixture({ profile: { ...ADMIN, role: 'user' } }).caller.getOverdraftCredits()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('admin.updateOverdraftCredits', () => {
  it('lets an admin save a whole number from 0 to 100 and audits it with the value before', async () => {
    for (const overdraftCredits of [0, 10, 100]) {
      const { caller, upsert, audit } = fixture({ stored: { value: 20 } });
      await expect(caller.updateOverdraftCredits({ overdraftCredits })).resolves.toEqual({ ok: true, overdraftCredits, auditRecorded: true });
      expect(upsert).toHaveBeenCalledExactlyOnceWith({ key: 'billing_overdraft_credits', value: overdraftCredits }, { onConflict: 'key' });
      expect(audit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        user_id: ADMIN.id, admin_id: ADMIN.id, action_type: 'billing_overdraft_credits',
        details: { from: { overdraftCredits: 20, source: 'configured' }, to: overdraftCredits },
      }));
    }
  });

  it.each([
    ['above 100', { overdraftCredits: 101 }],
    ['negative', { overdraftCredits: -1 }],
    ['fractional', { overdraftCredits: 2.5 }],
    ['text', { overdraftCredits: '10' }],
    ['missing', {}],
    ['with an extra field', { overdraftCredits: 10, extra: 1 }],
  ])('refuses a value %s without writing anything', async (_, bad) => {
    const { caller, upsert, audit } = fixture();
    await expect(caller.updateOverdraftCredits(bad as never)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(upsert).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it.each([
    ['a user', { ...ADMIN, role: 'user' }],
    ['a suspended admin', { ...ADMIN, status: 'suspended' }],
    ['a deleted admin', { ...ADMIN, is_deleted: 'true' }],
  ])('refuses %s without writing anything', async (_, profile) => {
    const { caller, upsert, audit } = fixture({ profile });
    await expect(caller.updateOverdraftCredits({ overdraftCredits: 10 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(upsert).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it('reports a write the database refused as forbidden, and does not audit it', async () => {
    const { caller, audit } = fixture({ upsertError: { code: '42501' } });
    await expect(caller.updateOverdraftCredits({ overdraftCredits: 10 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(audit).not.toHaveBeenCalled();
  });
});
