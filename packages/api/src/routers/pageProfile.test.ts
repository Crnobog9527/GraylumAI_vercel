/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { router } from '../trpc';
import { actorId, fixture } from '../services/__tests__/entitlementsFixture';
import { userRouter } from './user';
import { creditsRouter } from './credits';

const pages = router({ user: userRouter, credits: creditsRouter });

function request() {
  const f = fixture('pro');
  Object.assign(f.rows.profiles![0]!, { credits: 19, reply_language: 'en', phone: '8613800000000',
    avatar_url: '/images/avatar.jpg', created_at: '2026-10-01', private_field: 'private' });
  return { ...f, caller: pages.createCaller({ ...f.context, pageReadOnly: true }) };
}

describe('logged-in page batch profile', () => {
  it('uses one user-scoped row for concurrent admission, profile display and balance', async () => {
    const f = request();
    const [profile, balance] = await Promise.all([f.caller.user.getUserProfile(), f.caller.credits.getBalance()]);
    expect(f.reads.filter(r => r.table === 'profiles')).toHaveLength(1);
    expect(profile).toEqual({ id: actorId, email: 'entitlements@example.test', nickname: 'Test', full_name: 'Test',
      avatar_url: '/images/avatar.jpg', role: 'user', credits: 19, membership_level: 'pro', status: 'active',
      created_at: '2026-10-01', reply_language: 'en', reply_language_set: true, auth_provider: 'email',
      email_verified: true, phone_masked: '' });
    expect(balance).toEqual({ credits: 19, creditsExpiringSoon: 0, creditsExpiryDate: null });

    f.rows.profiles![0]!.status = 'deleted';
    await expect(f.caller.user.getUserProfile()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(f.reads.filter(r => r.table === 'profiles')).toHaveLength(2);
  });

  it('does not use the privileged admission fallback to display a profile or balance denied by RLS', async () => {
    const f = request();
    const refused = { data: null, error: { code: '42501' } };
    const select = () => ({ eq: () => ({ single: async () => refused }) });
    const deniedClient = { from: () => ({ select }) };
    const caller = pages.createCaller({ ...f.context, pageReadOnly: true,
      supabaseAuth: deniedClient as unknown as typeof f.client });
    await expect(caller.user.getUserProfile()).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    await expect(caller.credits.getBalance()).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
  });

  it('reads the updated display name if admission repaired an old profile', async () => {
    const f = request();
    f.rows.profiles![0]!.nickname = null;
    const profile = await f.caller.user.getUserProfile();
    expect(f.writes).toEqual([{ table: 'profiles', value: { nickname: 'entitlements' } }]);
    expect(profile.nickname).toBe('entitlements');
    expect(profile.full_name).toBe('entitlements');
  });

  it('reads a new balance in the next request for the verified actor', async () => {
    const f = request();
    expect(await f.caller.credits.getBalance()).toMatchObject({ credits: 19 });
    Object.assign(f.rows.profiles![0]!, { credits: 37 });
    const next = pages.createCaller({ ...f.context, pageReadOnly: true });
    expect(await next.credits.getBalance()).toMatchObject({ credits: 37 });
    expect(f.reads.filter(r => r.table === 'profiles')).toEqual(Array.from({ length: 2 }, () =>
      ({ table: 'profiles', column: 'id', value: actorId })));
  });
});
