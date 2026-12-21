/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CookieMethodsServer } from '@supabase/ssr';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ context: vi.fn(), fetchImage: vi.fn() }));
vi.mock('@/lib/shotviva-connect', () => ({ shotvivaRouteContext: mocks.context }));
vi.mock('@repo/api/src/services/connectors/shotviva/images', () => ({ fetchJobImage: mocks.fetchImage }));
import { GET } from './route';

const me = '00000000-0000-4000-8000-000000000001';
const JOB = '00000000-0000-4000-8000-0000000000bb';
const get = (job: string) => GET(new NextRequest(`https://www.graylum.com/api/connectors/shotviva/image?job=${job}`));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.context.mockResolvedValue({ admin: {}, profileId: me, baseUrl: 'https://shotviva.test' });
  mocks.fetchImage.mockResolvedValue({ ok: true, bytes: new Uint8Array([1, 2, 3]), contentType: 'image/webp' });
});

describe('GET /api/connectors/shotviva/image', () => {
  it('the signed-in user\'s own image, private and not sniffed', async () => {
    const response = await get(JOB);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/webp');
    // Kept by this browser only, and not for good: a free work's original can be unlocked on Shotviva (2026-11-29).
    expect(response.headers.get('cache-control')).toBe('private, max-age=600');
    expect(response.headers.get('cache-control')).not.toContain('immutable');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    // Bytes sharp cannot read are sent as they came (cardImage), so the card still shows them.
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(mocks.fetchImage).toHaveBeenCalledWith({ admin: {}, baseUrl: 'https://shotviva.test', profileId: me, jobId: JOB });
  });

  it('a bad id, a signed-out visitor, someone else\'s or an unfinished job: no image', async () => {
    expect((await get('../x')).status).toBe(400);
    mocks.context.mockResolvedValueOnce({ admin: {}, profileId: null, baseUrl: 'x' });
    expect((await get(JOB)).status).toBe(401);
    mocks.fetchImage.mockResolvedValueOnce({ ok: false, status: 404 });
    expect((await get(JOB)).status).toBe(404);
    mocks.fetchImage.mockRejectedValueOnce(new Error('private'));
    expect((await get(JOB)).status).toBe(502);
  });

  it.each([200, 401, 404, 502])('delivers a rotated session on status %s without retaining it in the image cache', async status => {
    mocks.context.mockImplementationOnce((_request: NextRequest, cookies?: CookieMethodsServer) => {
      cookies?.setAll!([{ name: 'sb-session', value: 'renewed', options: { path: '/' } }], {});
      return { admin: {}, profileId: status === 401 ? null : me, baseUrl: 'https://shotviva.test' };
    });
    if (status === 404) mocks.fetchImage.mockResolvedValueOnce({ ok: false, status });
    if (status === 502) mocks.fetchImage.mockRejectedValueOnce(new Error('unavailable'));
    const response = await get(JOB);
    expect(response.status).toBe(status);
    expect(response.headers.getSetCookie()).toEqual(['sb-session=renewed; Path=/']);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });

  it('the card gets a WebP at most twice its width, not Shotviva\'s full PNG', async () => {
    const { default: sharp } = await import('sharp');
    const png = await sharp({ create: { width: 1536, height: 1536, channels: 3, background: '#a87b54',
      noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).png().toBuffer();
    mocks.fetchImage.mockResolvedValueOnce({ ok: true, bytes: png, contentType: 'image/png' });
    const response = await get(JOB);
    expect(response.headers.get('content-type')).toBe('image/webp');
    const body = Buffer.from(await response.arrayBuffer());
    expect(body.byteLength).toBeLessThan(png.byteLength / 4);
    expect((await sharp(body).metadata()).width).toBe(840);
  });
});
