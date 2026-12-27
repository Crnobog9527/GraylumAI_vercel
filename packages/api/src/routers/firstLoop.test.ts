/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { afterEach, expect, it, vi } from 'vitest';
import { workspaceV3Router } from './workspaceV3';
import { allowsFirstLoopHost, firstLoopRouter } from './firstLoop';

const { setting, paid } = vi.hoisted(() => ({ setting: vi.fn(), paid: vi.fn() }));
vi.mock('../services/membershipEntitlements', () => ({ readMembershipEntitlements: paid }));
const env = {
  VERCEL: '1', VERCEL_PROJECT_PRODUCTION_URL: 'auth-staging.graylum.com', VERCEL_PROJECT_ID: 'test',
  V3_RUNTIME_STAGING_PROJECT_ID: 'test', VERCEL_GIT_REPO_OWNER: 'Crnobog9527', VERCEL_GIT_REPO_SLUG: 'GraylumAI_vercel',
  VERCEL_GIT_COMMIT_REF: 'staging', V3_RUNTIME_STAGING_DATABASE_HOST: 'test.supabase.co',
  NEXT_PUBLIC_SUPABASE_URL: 'https://test.supabase.co', V3_RUNTIME_PRODUCTION_PROJECT_ID: '', V3_RUNTIME_PRODUCTION_DATABASE_HOST: '',
};
const id = '40000000-0000-4000-8000-000000000001';
const allowed = { value: { version: 1, enabled: true, userIds: [id] } };
function context(signedIn = true) {
  const client = { rpc: async () => ({ data: null, error: null }),
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: setting, single: async () => ({ data: { id, role: 'user', status: 'active', credits: 0, nickname: 'test' }, error: null }) }) }) }) };
  return { headers: new Headers(), user: signedIn ? { id, app_metadata: { provider: 'email' }, user_metadata: {} } : null,
    isEmailVerified: true, authProvider: 'email', supabase: client, supabaseAuth: client, supabasePublic: {},
    supabaseAdmin: client, hasSupabaseAdminPrivileges: true } as never;
}
const caller = (signedIn = true) => firstLoopRouter.createCaller(context(signedIn));
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });
it('requires staging bindings on a deployment', () => {
  expect(allowsFirstLoopHost({})).toBe(false);
  expect(allowsFirstLoopHost(env)).toBe(true);
  expect(allowsFirstLoopHost({ ...env, VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'codex/w6-d7-flow' })).toBe(false);
  for (const key of Object.keys(env)) expect(allowsFirstLoopHost({ ...env, [key]: 'other' }), key).toBe(false);
});
it('requires authentication, an explicit listing and fresh paid access', async () => {
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  await expect(caller(false).access()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  setting.mockResolvedValue({ data: null, error: null });
  expect(await caller().access()).toBeNull();
  expect(paid).not.toHaveBeenCalled();
  setting.mockResolvedValue({ data: allowed, error: null });
  paid.mockResolvedValue({ level: 'free' });
  expect(await caller().access()).toBeNull();
  paid.mockResolvedValue({ level: 'pro' });
  expect(await caller().access()).toEqual({ actor: id });
  expect(paid).toHaveBeenCalledWith(expect.anything(), id);
});

it('accepts only the isolated local simulator with all origins on loopback', () => {
  const local = { NODE_ENV: 'development', SIM_KEEP_COMPILED: '1', SIM_ORIGIN: 'http://127.0.0.1:3011',
    NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:3012', NEXT_PUBLIC_APP_URL: 'http://127.0.0.1:3013' };
  expect(allowsFirstLoopHost(local)).toBe(true);
  for (const key of Object.keys(local)) expect(allowsFirstLoopHost({ ...local, [key]: 'https://external.example' })).toBe(false);
  expect(allowsFirstLoopHost({ ...local, VERCEL: '1' })).toBe(false);
  expect(allowsFirstLoopHost({ ...local, V3_RUNTIME_PRODUCTION_DATABASE_HOST: 'other' })).toBe(false);
});

it('identifies the isolated local host only for the listed member', async () => {
  for (const key of [...Object.keys(env), 'V3_RUNTIME_PRODUCTION_PROJECT_ID', 'V3_RUNTIME_PRODUCTION_DATABASE_HOST']) vi.stubEnv(key, '');
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('SIM_KEEP_COMPILED', '1');
  for (const key of ['SIM_ORIGIN', 'NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_APP_URL']) vi.stubEnv(key, 'http://127.0.0.1:3011');
  setting.mockResolvedValue({ data: allowed, error: null });
  paid.mockResolvedValue({ level: 'pro' });
  expect(await caller().access()).toEqual({ actor: id, localSimulation: true });
  paid.mockResolvedValue({ level: 'free' });
  expect(await caller().access()).toBeNull();
});

it('distinguishes a failed allowlist read from revocation in both gates', async () => {
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  paid.mockResolvedValue({ level: 'gold' });
  const editor = caller();
  const workspace = workspaceV3Router.createCaller(context());
  setting.mockResolvedValue({ data: allowed, error: null });
  expect(await editor.access()).toEqual({ actor: id });
  expect(await workspace.access()).toEqual({ enabled: true });
  paid.mockClear();
  for (const read of [() => ({ data: allowed, error: { message: 'db' } }), () => { throw new Error('down'); }]) {
    setting.mockImplementation(read);
    await expect(editor.access()).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    await expect(workspace.access()).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
  }
  setting.mockResolvedValue({ data: { value: { ...allowed.value, userIds: [] } }, error: null });
  expect(await editor.access()).toBeNull();
  expect(await workspace.access()).toEqual({ enabled: false });
  expect(paid).not.toHaveBeenCalled();
});
