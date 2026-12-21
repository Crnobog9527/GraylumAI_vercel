/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { beforeEach, expect, it, vi } from 'vitest';
import { avatarVideoRouter } from './avatarVideo';

const mocks = vi.hoisted(() => ({
  staging: vi.fn(), access: vi.fn(), member: vi.fn(), library: vi.fn(), opc: vi.fn(),
}));
vi.mock('../services/turn/settings/stagingEnvironment', () => ({ stagingRuntimeWindow: mocks.staging }));
vi.mock('../services/turn/settings/stagingPolicy', () => ({ assertStagingReadAccess: mocks.access }));
vi.mock('../services/membershipEntitlements', () => ({ readMembershipEntitlements: mocks.member }));
vi.mock('../services/opc/service', () => ({ opcService: mocks.opc }));

const id = crypto.randomUUID();
const workItemId = crypto.randomUUID();
const versionId = crypto.randomUUID();
const input = { workItemId, versionId, kind: 'photo', quality: 'turbo', ratio: '9:16' } as const;
function caller(loggedIn = true) {
  const profile = { id, role: 'user', status: 'active', is_deleted: 'false', credits: 0, nickname: 'Test', email: 'test@example.test' };
  const query = { select: () => query, eq: () => query, single: async () => ({ data: profile, error: null }) };
  const db = { from: () => query };
  return avatarVideoRouter.createCaller({ headers: new Headers(), user: loggedIn ? { id, email: profile.email,
    app_metadata: { provider: 'email' }, user_metadata: { email_verified: true } } : null,
    isEmailVerified: true, authProvider: 'email', userRole: 'user', supabase: db, supabaseAuth: db,
    supabaseAdmin: db, hasSupabaseAdminPrivileges: true } as never);
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.member.mockResolvedValue({ level: 'pro' });
  mocks.opc.mockReturnValue({ library: mocks.library });
  mocks.library.mockResolvedValue({ businesses: [{ name: '品牌', accounts: [{
    displayName: '账号', platform: '平台', sourceVersionId: crypto.randomUUID(), items: [{
      workItemId, title: '选题', contentType: 'video', sourceAvailable: true, archived: false, deleted: false,
      content: [{ id: versionId, kind: 'script', status: 'final', version: 1, body: '定稿', title: null, createdAt: '2026-12-20',
        sourceAvailable: true, contentAvailable: true }],
    }],
  }] }] });
});

it.each(['pro', 'gold'])('reads as the signed-in %s and rechecks the current version before simulation', async level => {
  mocks.member.mockResolvedValue({ level });
  const api = caller();
  expect((await api.topics()).topics[0]?.script).toBe('定稿');
  expect(mocks.opc.mock.calls[0]?.[3]).toBe(id);
  await expect(api.simulate(input)).resolves.toMatchObject({ seconds: 1 });
  mocks.library.mockResolvedValue({ businesses: [] });
  await expect(api.simulate(input)).rejects.toMatchObject({ code: 'CONFLICT' });
});
it('blocks free membership, other deployments, unauthorized testers and logged-out visitors', async () => {
  mocks.member.mockResolvedValue({ level: 'free' });
  await expect(caller().topics()).resolves.toEqual({ member: false, topics: [] });
  await expect(caller().simulate(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  mocks.member.mockResolvedValue({ level: 'gold' });
  mocks.staging.mockImplementationOnce(() => { throw new Error('wrong deployment'); });
  await expect(caller().topics()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  mocks.access.mockRejectedValueOnce(new Error('denied'));
  await expect(caller().simulate(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(caller(false).topics()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  expect(mocks.library).not.toHaveBeenCalled();
});

it('keeps membership with no final and rejects the old id when the same topic gets a new final', async () => {
  const api = caller();
  const library = await mocks.library();
  const script = library.businesses[0].accounts[0].items[0].content[0];
  script.status = 'draft';
  await expect(api.topics()).resolves.toEqual({ member: true, topics: [] });
  await expect(api.simulate(input)).rejects.toMatchObject({ code: 'CONFLICT' });
  Object.assign(script, { status: 'final', version: 2, id: crypto.randomUUID(), body: '已经更新的口播稿' });
  await expect(api.simulate(input)).rejects.toMatchObject({ code: 'CONFLICT' });
  await expect(api.simulate({ ...input, versionId: script.id })).resolves.toMatchObject({ seconds: 2 });
});
