/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ signed: vi.fn() }));
vi.mock('@repo/api/src/services/profileAvatar/storage', () => ({ AVATAR_REDIRECT_CACHE_SECONDS: 600, avatarSignedUrl: mocks.signed }));
import { GET } from './route';

const PATH = '00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002.webp';
const get = (path: string) => GET(new NextRequest(`https://auth-staging.graylum.com/api/avatars/${path}`),
  { params: Promise.resolve({ path: path.split('/') }) });

beforeEach(() => { vi.clearAllMocks(); });

describe('GET /api/avatars/<path>', () => {
  it('redirects to the signed R2 address, cached less than its signature lasts', async () => {
    mocks.signed.mockResolvedValue('https://acct.r2.cloudflarestorage.com/b/profile-avatars/x?X-Amz-Signature=s');
    const response = await get(PATH);
    expect(mocks.signed).toHaveBeenCalledWith(PATH);
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://acct.r2.cloudflarestorage.com/b/profile-avatars/x?X-Amz-Signature=s');
    expect(response.headers.get('cache-control')).toBe('public, max-age=600');
  });

  it('a name the service never writes, or storage that cannot sign: not found, not cached', async () => {
    mocks.signed.mockResolvedValueOnce(null);
    const response = await get('x/../../y.png');
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('no-store');
    mocks.signed.mockRejectedValueOnce(new Error('down'));
    expect((await get(PATH)).status).toBe(404);
  });
});
