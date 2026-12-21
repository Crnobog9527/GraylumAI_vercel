/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// The login check and the maintenance switch are read together; refusals, their order and their logs are unchanged.
import { afterEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
const mocks = vi.hoisted(() => ({ handle: vi.fn(), auth: vi.fn(), admin: vi.fn(), log: vi.fn() }));
vi.mock('@trpc/server/adapters/fetch', () => ({ fetchRequestHandler: mocks.handle }));
vi.mock('@/lib/server-log', () => ({ logServerError: mocks.log }));
vi.mock('@repo/api/src/root', () => ({ appRouter: {} }));
vi.mock('@supabase/ssr', async original => ({ ...await original<typeof import('@supabase/ssr')>(), createServerClient: mocks.auth }));
vi.mock('@supabase/supabase-js', async original => ({
  ...await original<typeof import('@supabase/supabase-js')>(), createClient: mocks.admin,
}));
vi.mock('@/lib/site-config', () => ({ resolveSupabaseCookieOptions: () => ({}) }));
import { AuthApiError, AuthRetryableFetchError, AuthSessionMissingError } from '@supabase/supabase-js';
import { GET, POST } from './route';
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.clearAllMocks(); });

const SESSION = { Cookie: 'sb-synthetic-auth-token=synthetic' };
type Login = 'member' | 'admin' | 'signedOut' | 'erased' | 'unavailable';
type Switch = 'on' | 'off' | 'readError' | 'thrown' | 'noServiceKey';

function arrange(login: Login, maintenance: Switch, order: string[] = []) {
  if (maintenance !== 'noServiceKey') vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'SYNTHETIC');
  else vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
  const failure = login === 'unavailable' ? new AuthRetryableFetchError('temporary', 503)
    : login === 'erased' ? new AuthApiError('User from sub claim in JWT does not exist', 403, 'user_not_found')
    : login === 'signedOut' ? new AuthSessionMissingError() : null;
  const getUser = vi.fn(async () => {
    order.push('login');
    return failure ? { data: { user: null }, error: failure } : { data: { user: { id: 'synthetic-user' } }, error: null };
  });
  const role = login === 'admin' ? 'admin' : 'user';
  const profile = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { role }, error: null }) }) }) }) };
  mocks.auth.mockReturnValue({ auth: { getUser }, ...profile });
  const read = vi.fn(async () => {
    order.push('maintenance');
    if (maintenance === 'thrown') throw new Error('synthetic transport failure');
    if (maintenance === 'readError') return { data: null, error: { code: 'PGRST000' } };
    return { data: { value: maintenance === 'on' }, error: null };
  });
  mocks.admin.mockReturnValue({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: read }) }) }) });
  mocks.handle.mockResolvedValue(new Response('handled'));
  return { getUser, read };
}

const post = (headers: Record<string, string> = SESSION) =>
  POST(new NextRequest('http://localhost/api/trpc/runtime.start', { method: 'POST', headers }));

it('sends the maintenance read before the login check answers', async () => {
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'SYNTHETIC');
  let answerLogin!: (value: unknown) => void;
  mocks.auth.mockReturnValue({ auth: { getUser: () => new Promise(resolve => { answerLogin = resolve; }) } });
  const read = vi.fn(async () => ({ data: { value: false }, error: null }));
  mocks.admin.mockReturnValue({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: read }) }) }) });
  mocks.handle.mockResolvedValue(new Response('handled'));
  const pending = post();
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  answerLogin({ data: { user: { id: 'synthetic-user' } }, error: null });
  expect((await pending).status).toBe(200);
});

// Expected results are the refusals the sequential entry produced (login first, then the switch, then the role).
const cases: Array<[Login, Switch, number, string | null]> = [
  ['member', 'off', 200, null],
  ['member', 'on', 503, 'MAINTENANCE'],
  ['admin', 'on', 200, null],
  ['signedOut', 'off', 200, null],
  ['signedOut', 'on', 503, 'MAINTENANCE'],
  ['erased', 'off', 200, null],
  ['erased', 'on', 503, 'MAINTENANCE'],
  ['unavailable', 'on', 503, 'AUTH_UNAVAILABLE'],
  ['unavailable', 'readError', 503, 'AUTH_UNAVAILABLE'],
  ['unavailable', 'noServiceKey', 503, 'AUTH_UNAVAILABLE'],
  ['unavailable', 'thrown', 503, 'AUTH_UNAVAILABLE'],
  ['member', 'readError', 200, null],
  ['member', 'noServiceKey', 200, null],
];
it.each(cases)('%s with the switch %s keeps the old answer %i (%s)', async (login, maintenance, status, reason) => {
  const { getUser } = arrange(login, maintenance);
  const response = await post();
  expect(response.status).toBe(status);
  expect(getUser).toHaveBeenCalledTimes(login === 'unavailable' ? 2 : 1);
  expect(mocks.handle).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
  if (status === 503) expect(await response.json()).toEqual({ error: { code: 'SERVICE_UNAVAILABLE',
    message: reason === 'MAINTENANCE' ? '系统维护中，暂时无法使用该接口' : '登录服务暂时不可用，请稍后重试' } });
  const logged = mocks.log.mock.calls.map(call => call[1] === 'trpc_service_unavailable' ? call[2].reasonCode : call[1]);
  // A switch read that failed while login was down is never judged or logged, exactly as before.
  const switchLog = login === 'unavailable' ? []
    : maintenance === 'readError' ? ['trpc_maintenance_mode_read_failed']
    : maintenance === 'noServiceKey' ? ['trpc_service_role_key_missing'] : [];
  expect(logged).toEqual([...switchLog, ...(reason ? [reason] : [])]);
});

it('rethrows a thrown switch read only once login succeeded, as the sequential read did', async () => {
  arrange('member', 'thrown');
  await expect(post()).rejects.toThrow('synthetic transport failure');
  expect(mocks.handle).not.toHaveBeenCalled();
});

it('fails closed on an unreadable switch in production after a successful login', async () => {
  vi.stubEnv('VERCEL_ENV', 'production');
  arrange('member', 'readError');
  expect((await post()).status).toBe(503);
});

// With a session cookie that then fails verification, the key list widens; those protected procedures refuse unread.
it('reads only the public keys for a request that carries no session cookie', async () => {
  for (const [headers, expected] of [[{}, ['maintenance_mode']], [SESSION, ['maintenance_mode', 'publish_monitor_enabled']]] as const) {
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'SYNTHETIC');
    mocks.auth.mockReturnValue({ auth: { getUser: async () => ({ data: { user: null }, error: new AuthSessionMissingError() }) } });
    const read = vi.fn<(column: string, keys: string[]) => Promise<unknown>>(
      async () => ({ data: [{ key: 'maintenance_mode', value: false }], error: null }));
    mocks.admin.mockReturnValue({ from: () => ({ select: () => ({ in: read }) }) });
    mocks.handle.mockResolvedValue(new Response('handled'));
    const req = new NextRequest('http://localhost/api/trpc/publishMonitor.connections?batch=1', { headers });
    expect((await GET(req)).status).toBe(200);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0]?.[1]).toEqual(expected);
    vi.clearAllMocks();
  }
});
