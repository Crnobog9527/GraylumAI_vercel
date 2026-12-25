/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import { appRouter } from '../root';
import { logger } from '../lib/logger';
import { GROWTH_ERRORS } from '../shared/growth/contract';
import { growthRouter } from './growth';

const id = (n: number) => `41000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const summary = { contractVersion: 1, businessId: id(2), asOf: '2026-12-26T00:00:00.123456+00:00', today: '2026-12-26', stage: null, goals: [], slots: [], days: [],
  daysFrom: '2026-12-01', undated: [], waiting: [], connections: [], publications: [], tries: [], lessons: [] };
type Reply = { data: unknown; error: { message: string; code?: string } | null };

function fixture(options: { listed?: boolean; admin?: boolean; signedIn?: boolean; reply?: Reply } = {}) {
  const calls: { client: string; name: string; args: unknown }[] = [];
  const client = (name: string) => ({
    rpc: async (fn: string, args: unknown) => { calls.push({ client: name, name: fn, args }); return options.reply ?? { data: summary, error: null }; },
    from: (table: string) => {
      const row = table === 'system_settings' ? { value: { version: 1, enabled: true, userIds: options.listed === false ? [id(9)] : [id(1)] } }
        : { id: id(1), role: 'user', status: 'active', credits: 0, nickname: 'n' };
      const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: row, error: null }), single: async () => ({ data: row, error: null }) };
      return query;
    },
  });
  const user = client('user');
  const caller = growthRouter.createCaller({ headers: new Headers(),
    user: options.signedIn === false ? null : { id: id(1), app_metadata: { provider: 'email' }, user_metadata: { email_verified: true } },
    isEmailVerified: true, authProvider: 'email', supabase: user, supabaseAuth: user, supabasePublic: {},
    supabaseAdmin: client('admin'), hasSupabaseAdminPrivileges: options.admin ?? true } as never);
  return { caller, growthCalls: () => calls.filter(call => call.name.startsWith('growth_')) };
}
const write = { requestId: id(50), businessId: id(2) };
const take = { ...write, slotId: id(3), workItemId: id(4), expectedRevision: 0 };

describe('growth router', () => {
  it('is registered on the app router with every contract entry', () => {
    expect(Object.keys(appRouter._def.procedures).filter(name => name.startsWith('growth.')).sort()).toEqual(['growth.acceptGoals', 'growth.attachPost',
      'growth.decideReview', 'growth.publications', 'growth.recordPublication', 'growth.saveLesson', 'growth.saveSlots', 'growth.settleTry',
      'growth.summary', 'growth.takeSlot']);
  });
  it('is off for users who are not listed, without a service-role client and when signed out; nothing is read or written', async () => {
    for (const options of [{ listed: false }, { admin: false }]) {
      const f = fixture(options);
      await expect(f.caller.summary({ businessId: id(2) })).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'GROWTH_OFF' });
      await expect(f.caller.takeSlot(take)).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'GROWTH_OFF' });
      expect(f.growthCalls()).toEqual([]);
    }
    const out = fixture({ signedIn: false });
    await expect(out.caller.summary({ businessId: id(2) })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(out.growthCalls()).toEqual([]);
  });
  it('reads as the signed-in user, never as a user the caller names', async () => {
    const f = fixture();
    expect(await f.caller.summary({ businessId: id(2) })).toEqual(summary);
    expect(f.growthCalls()).toEqual([{ client: 'admin', name: 'growth_summary', args: { a: id(1), b: id(2), p_from: null } }]);
    await expect(f.caller.takeSlot({ ...take, actorId: id(9) } as never)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.growthCalls()).toHaveLength(1);
  });
  it('sends one write as one call with the checked input', async () => {
    const f = fixture({ reply: { data: { slotId: id(3), revision: 1, workItemId: id(4) }, error: null } });
    expect(await f.caller.takeSlot(take)).toEqual({ slotId: id(3), revision: 1, workItemId: id(4) });
    expect(f.growthCalls()).toEqual([{ client: 'admin', name: 'growth_take_slot', args: { a: id(1), p: take } }]);
  });
  it('turns every database refusal into its own stable code', async () => {
    const expected: Partial<Record<string, string>> = { GROWTH_NOT_FOUND: 'NOT_FOUND', GROWTH_OFF: 'FORBIDDEN', GROWTH_INPUT_INVALID: 'BAD_REQUEST',
      GROWTH_GOAL_INVALID: 'BAD_REQUEST', GROWTH_REASON_REQUIRED: 'BAD_REQUEST', GROWTH_TEXT_NAMES_WORK: 'BAD_REQUEST', GROWTH_UNAVAILABLE: 'INTERNAL_SERVER_ERROR' };
    for (const message of GROWTH_ERRORS) {
      await expect(fixture({ reply: { data: null, error: { message, code: 'PT409' } } }).caller.takeSlot(take))
        .rejects.toMatchObject({ code: expected[message] ?? 'CONFLICT', message });
    }
    await expect(fixture({ reply: { data: null, error: { message: 'PUBLISH_MONITOR_ACCOUNT_CLOSED', code: '42501' } } }).caller.takeSlot(take))
      .rejects.toMatchObject({ code: 'FORBIDDEN', message: 'GROWTH_OFF' });
  });
  it('hides unknown failures and logs neither the message nor ids', async () => {
    const log = vi.spyOn(logger, 'error').mockImplementation(() => undefined as never);
    const secret = `duplicate key ${id(4)}`;
    await expect(fixture({ reply: { data: null, error: { message: secret, code: '23505' } } }).caller.takeSlot(take))
      .rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR', message: 'GROWTH_UNAVAILABLE' });
    await expect(fixture({ reply: { data: { ...summary, contractVersion: 2 }, error: null } }).caller.summary({ businessId: id(2) }))
      .rejects.toMatchObject({ message: 'GROWTH_UNAVAILABLE' });
    expect(log.mock.calls).toEqual([['api', 'growth_call_failed', { call: 'growth_take_slot', errorCode: '23505' }],
      ['api', 'growth_call_failed', { call: 'growth_summary', errorCode: null }]]);
    log.mockRestore();
  });
});
