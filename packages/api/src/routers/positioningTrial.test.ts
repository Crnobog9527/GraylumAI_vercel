/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { beforeEach, expect, it, vi } from 'vitest';
import { positioningTrialRouter } from './positioningTrial';
import { initialTrial } from '../services/positioningTrial/flow';

const storage = vi.hoisted(() => ({ get: vi.fn(), eval: vi.fn() }));
vi.mock('@upstash/redis', () => ({ Redis: class { get = storage.get; eval = storage.eval; } }));
vi.mock('../services/redisEnvironment', () => ({ redisEnvironment: () => ({}) }));
vi.mock('./runtime', () => ({ runtimeRouter: { createCaller: () => ({ reportAvailable: async () => ({ priceCredits: 1000 }) }) } }));

const id = '40000000-0000-4000-8000-000000000001';
function fixture(enabled: boolean, error: string | null = null) {
  const rpc = vi.fn(async () => ({ error: error ? { message: error } : null }));
  const client = { rpc, from: (table: string) => {
    const data = table === 'system_settings' ? { value: { version: 1, enabled, userIds: [id] } }
      : { id, role: 'user', status: 'active', credits: 0, nickname: 'n' };
    const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data, error: null }),
      single: async () => ({ data, error: null }) };
    return query;
  } };
  const caller = positioningTrialRouter.createCaller({ headers: new Headers(),
    user: { id, app_metadata: { provider: 'email' }, user_metadata: { email_verified: true } },
    isEmailVerified: true, authProvider: 'email', supabase: client, supabaseAuth: client, supabasePublic: {},
    supabaseAdmin: client, hasSupabaseAdminPrivileges: true } as never);
  return { caller, rpc };
}

beforeEach(() => { vi.clearAllMocks(); });
it('denies unlisted users and unknown entitlement before reading any trial', async () => {
  await expect(fixture(false).caller.read()).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(fixture(true, 'UNAVAILABLE').caller.read()).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
  expect(storage.get).not.toHaveBeenCalled();
});
it('binds a free trial to the viewer, compares the quote again, and refuses a concurrent write', async () => {
  const { caller, rpc } = fixture(true, 'REPORT_MEMBERSHIP_REQUIRED');
  const state = initialTrial(new Date().toISOString());
  state.phase = 'quote';
  state.answers = { niche: '示例', audience: '家庭' };
  storage.get.mockResolvedValue(state);
  const generate = (acceptedCredits: number) => caller.advance({ revision: 0, action: { kind: 'generate', acceptedCredits } });
  await expect(generate(900)).rejects.toThrow('REPORT_PRICE_CHANGED');
  expect(storage.eval).not.toHaveBeenCalled();
  storage.eval.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
  await expect(generate(1000)).rejects.toThrow('TRIAL_CONFLICT');
  await expect(generate(1000)).resolves.toMatchObject({ paid: false, facts: null, strategy: null, report: { cost: 1000 } });
  expect(storage.get).toHaveBeenCalledWith(expect.stringContaining(id));
  expect(rpc).toHaveBeenCalledWith('report_membership_check', { p_actor_id: id });
  expect(rpc).toHaveBeenCalledTimes(3);
});
