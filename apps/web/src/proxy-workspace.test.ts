/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';

const { getUser, maintenance, profile } = vi.hoisted(() => ({
  getUser: vi.fn(), maintenance: vi.fn(), profile: vi.fn(),
}));
vi.mock('@supabase/ssr', () => ({ createServerClient: () => ({ auth: { getUser }, from: profile }) }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: maintenance }) }) }),
}) }));
const { proxy } = await import('./proxy');
afterEach(() => vi.unstubAllEnvs());

it('starts the workspace maintenance check during auth and still blocks a non-admin during maintenance', async () => {
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'local-test-only');
  const auth = Promise.withResolvers<{ data: { user: { id: string; email_confirmed_at: string } } }>();
  getUser.mockReturnValue(auth.promise);
  maintenance.mockResolvedValue({ data: { value: true } });
  profile.mockReturnValue({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { role: 'user' } }) }) }) });
  const response = proxy(new NextRequest('http://localhost/app/workspace'));
  await vi.waitFor(() => expect(getUser).toHaveBeenCalledOnce());
  expect(maintenance).toHaveBeenCalledOnce();
  expect(profile).not.toHaveBeenCalled();
  auth.resolve({ data: { user: { id: 'user', email_confirmed_at: '2026-12-29' } } });
  expect((await response).headers.get('location')).toContain('/maintenance');
  expect(profile).toHaveBeenCalledOnce();
});
