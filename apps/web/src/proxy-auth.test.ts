import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const getUser = vi.fn();
vi.mock('@supabase/ssr', () => ({
  createServerClient: () => ({ auth: { getUser } }),
}));
vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn() }));
vi.mock('@/lib/rateLimit', () => ({ checkRateLimit: vi.fn(async () => ({ success: true })) }));
vi.mock('@/lib/server-log', () => ({ logServerError: vi.fn() }));

const { proxy } = await import('./proxy');

async function get(url: string) {
  const response = await proxy(new NextRequest(url));
  return { status: response.status, location: response.headers.get('location') };
}

describe('proxy login requirement on every host', () => {
  beforeEach(() => {
    getUser.mockResolvedValue({ data: { user: null } });
  });

  it('only overrides device denial for a verified visit to the staging studio', async () => {
    const host = 'auth-staging.graylum.com';
    const env = {
      VERCEL: '1', VERCEL_PROJECT_PRODUCTION_URL: host, VERCEL_GIT_COMMIT_REF: 'staging',
      VERCEL_GIT_REPO_OWNER: 'Crnobog9527', VERCEL_GIT_REPO_SLUG: 'GraylumAI_vercel',
      VERCEL_PROJECT_ID: 'test', V3_RUNTIME_STAGING_PROJECT_ID: 'test',
      V3_RUNTIME_STAGING_DATABASE_HOST: 'test.supabase.co', NEXT_PUBLIC_SUPABASE_URL: 'https://test.supabase.co',
      V3_RUNTIME_STAGING_WINDOW_ID: 'fc1f5120-556a-476f-aa4c-aa414a576647',
    };
    const policy = async (path = '/app/avatar-video', domain = host, header = domain) =>
      (await proxy(new NextRequest('https://' + domain + path, { headers: { host: header } }))).headers.get('permissions-policy');
    try {
      for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
      expect(await policy()).toBeNull();
      getUser.mockResolvedValue({ data: { user: { email_confirmed_at: null } } });
      expect(await policy()).toBeNull();
      getUser.mockResolvedValue({ data: { user: { email_confirmed_at: '2026-12-21T00:00:00Z' } } });
      expect(await policy()).toMatch(/^camera=\(self\), microphone=\(self\), geolocation=\(\)/);
      for (const path of ['/app', '/app/avatar-video/extra', '/app/avatar-video-other']) expect(await policy(path)).toBeNull();
      expect(await policy(undefined, 'www.graylum.com')).toBeNull();
      expect(await policy(undefined, host, 'other.example')).toBeNull();
      vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'main');
      expect(await policy()).toBeNull();
    } finally { vi.unstubAllEnvs(); }
  });

  it('sends anonymous visitors on every host to login on that host', async () => {
    for (const host of ['www.graylum.com', 'auth-staging.graylum.com', 'example-preview.vercel.app', 'app.graylum.com',
      'new.example.com']) {
      expect(await get(`https://${host}/app/profile`)).toEqual({
        status: 307,
        location: `https://${host}/login?redirect=%2Fapp%2Fprofile`,
      });
    }
  });

  it('passes a public page language on when a signed-in visitor is sent away from login (CHAT-LANGUAGE)', async () => {
    getUser.mockResolvedValue({ data: { user: { email: 'a@example.com', email_confirmed_at: '2026-09-30T00:00:00Z' } } });
    expect(await get('https://auth-staging.graylum.com/login?action=signup&lang=zh-Hant&redirect=%2Fapp%2Fpositioning')).toEqual({
      status: 307, location: 'https://auth-staging.graylum.com/app/positioning?entry_lang=zh-Hant' });
    expect((await get('https://auth-staging.graylum.com/login?lang=fr&redirect=%2Fapp%2Fprofile')).location)
      .toBe('https://auth-staging.graylum.com/app/profile');
    getUser.mockResolvedValue({ data: { user: { email: 'a@example.com', email_confirmed_at: null } } });
    const unverified = new URL((await get('https://auth-staging.graylum.com/login?lang=en&redirect=%2Fapp%2Fprofile')).location!);
    expect([unverified.pathname, unverified.searchParams.get('entry_lang')]).toEqual(['/verify-email', 'en']);
  });

  it('sends a verified user away from login on the staging domain', async () => {
    getUser.mockResolvedValue({ data: { user: { email: 'a@example.com', email_confirmed_at: '2026-09-30T00:00:00Z' } } });
    expect(await get('https://auth-staging.graylum.com/login?redirect=%2Fapp%2Fprofile')).toEqual({
      status: 307,
      location: 'https://auth-staging.graylum.com/app/profile',
    });
    // A return target saved before the /app move still lands on the moved page.
    expect(await get('https://www.graylum.com/login?redirect=%2Fprofile%3Ftab%3Dx')).toEqual({
      status: 307,
      location: 'https://www.graylum.com/app/profile?tab=x',
    });
  });

  it('sends an unverified user to the verify page without the email in the URL', async () => {
    getUser.mockResolvedValue({ data: { user: { email: 'a+b@example.com', email_confirmed_at: null } } });
    const cases = [
      ['https://auth-staging.graylum.com/app/profile?tab=x', 'https://auth-staging.graylum.com/verify-email?redirect=%2Fapp%2Fprofile%3Ftab%3Dx'],
      // An old return target is moved under /app before it is passed on.
      ['https://auth-staging.graylum.com/login?redirect=%2Fpositioning', 'https://auth-staging.graylum.com/verify-email?redirect=%2Fapp%2Fpositioning'],
      ['http://localhost:3000/app/profile', 'http://localhost:3000/verify-email?redirect=%2Fapp%2Fprofile'],
      ['https://www.graylum.com/login?redirect=%2Fprofile', 'https://www.graylum.com/verify-email?redirect=%2Fapp%2Fprofile'],
    ];
    for (const [from, location] of cases) {
      expect(await get(from)).toEqual({ status: 307, location });
    }
  });

  it('keeps public pages open on the staging domain', async () => {
    for (const path of ['/login', '/verify-email', '/landing', '/forgot-password', '/reset-password']) {
      expect((await get(`https://auth-staging.graylum.com${path}`)).status).toBe(200);
    }
  });

  it('lets a signed-in user open the reset pages instead of bouncing them like the login page', async () => {
    getUser.mockResolvedValue({ data: { user: { email: 'a@example.com', email_confirmed_at: '2026-09-30T00:00:00Z' } } });
    for (const path of ['/forgot-password', '/reset-password']) {
      expect(await get(`https://auth-staging.graylum.com${path}`)).toEqual({ status: 200, location: null });
    }
  });

  it('treats every host alike, look-alike hosts included', async () => {
    for (const host of ['www.graylum.com', 'evilgraylum.com']) {
      expect(await get(`https://${host}/landing/preview/l`)).toEqual({ status: 200, location: null });
      expect(await get(`https://${host}/app/profile`)).toEqual({
        status: 307,
        location: `https://${host}/login?redirect=%2Fapp%2Fprofile`,
      });
    }
  });

  it('serves login and sign-up on the production host itself instead of forwarding them', async () => {
    for (const path of ['/login?action=signup', '/register', '/verify-email', '/forgot-password']) {
      expect(await get(`https://www.graylum.com${path}`), path).toEqual({ status: 200, location: null });
    }
  });
});
