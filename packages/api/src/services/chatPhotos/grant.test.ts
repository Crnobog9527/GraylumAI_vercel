/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import { folder } from '../../lib/fileStore';
import { r2Client } from '../../lib/fileStore/r2';
import { PHOTO_GRANT_SECONDS, fetchGrantedPhoto, photoGrantUrl, type GrantClient } from './grant';
import { CHAT_PHOTO_BUCKET, CHAT_PHOTO_MAX_BYTES } from './photos';

const ME = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const SESSION = '00000000-0000-4000-8000-0000000000a1';
const SESSION_2 = '00000000-0000-4000-8000-0000000000a2';
const PHOTO = `${ME}/${SESSION}.7.0.00000000-0000-4000-8000-000000000071.jpg`;
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const R2 = { endpoint: 'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com', bucket: 'graylum-test',
  creds: { accessKeyId: 'test-id', secretAccessKey: 'test-secret', region: 'auto' } };

function signer(result: unknown = undefined) {
  const real = folder(r2Client(R2), CHAT_PHOTO_BUCKET);
  const createSignedUrl = vi.fn(async (path: string, expires: number) => result ?? real.createSignedUrl(path, expires));
  const from = vi.fn(() => ({ createSignedUrl }));
  return { client: { fileStorage: { from } } as unknown as GrantClient, createSignedUrl, from };
}
const grantOf = async () => {
  const url = new URL((await photoGrantUrl({ client: signer().client, appOrigin: 'https://www.graylum.com', profileId: ME,
    sessionId: SESSION, path: PHOTO }))!);
  return url.searchParams.get('t')!;
};

describe('photoGrantUrl: the only way Shotviva reads a photo', () => {
  it('a Graylum https address carrying an R2 signature valid a few minutes, for this conversation\'s photo', async () => {
    const s = signer();
    const url = await photoGrantUrl({ client: s.client, appOrigin: 'https://auth-staging.graylum.com', profileId: ME, sessionId: SESSION,
      path: PHOTO });
    expect(s.from).toHaveBeenCalledWith(CHAT_PHOTO_BUCKET);
    expect(s.createSignedUrl).toHaveBeenCalledWith(PHOTO, PHOTO_GRANT_SECONDS);
    expect(PHOTO_GRANT_SECONDS).toBeLessThanOrEqual(600);
    const parsed = new URL(url!);
    expect(parsed.origin).toBe('https://auth-staging.graylum.com');
    expect(parsed.pathname).toBe('/api/chat-photos/shared');
    expect(parsed.searchParams.get('p')).toBe(PHOTO);
    const query = new URLSearchParams(Buffer.from(parsed.searchParams.get('t')!, 'base64url').toString());
    expect(query.get('X-Amz-Expires')).toBe(String(PHOTO_GRANT_SECONDS));
    expect(query.get('X-Amz-SignedHeaders')).toBe('host');
    expect(url).not.toContain('r2.cloudflarestorage.com');
  });

  it('another account\'s or conversation\'s photo, plain http, credentials or a path on the origin: no address, nothing signed', async () => {
    const s = signer();
    const grant = (over: object) => photoGrantUrl({ client: s.client, appOrigin: 'https://www.graylum.com', profileId: ME,
      sessionId: SESSION, path: PHOTO, ...over });
    expect(await grant({ profileId: OTHER })).toBeNull();
    expect(await grant({ sessionId: SESSION_2 })).toBeNull();
    for (const appOrigin of ['http://www.graylum.com', 'https://u:p@www.graylum.com', 'https://www.graylum.com/evil', 'not a url'])
      expect(await grant({ appOrigin }), appOrigin).toBeNull();
    expect(s.createSignedUrl).not.toHaveBeenCalled();
    const refused = signer({ data: null, error: new Error('no') });
    expect(await photoGrantUrl({ client: refused.client, appOrigin: 'https://www.graylum.com', profileId: ME, sessionId: SESSION,
      path: PHOTO })).toBeNull();
    const longer = signer({ data: { signedUrl: (await folder(r2Client(R2), CHAT_PHOTO_BUCKET).createSignedUrl(PHOTO, 3600)).data!.signedUrl },
      error: null });
    expect(await photoGrantUrl({ client: longer.client, appOrigin: 'https://www.graylum.com', profileId: ME, sessionId: SESSION,
      path: PHOTO }), 'a signature valid longer than the grant is not handed out').toBeNull();
  });
});

describe('fetchGrantedPhoto (the route behind the address)', () => {
  const objectUrl = (kind: string, path: string) => r2Client(R2).objectUrl(`${kind}/${path}`);
  const jpeg = (headers: Record<string, string> = {}, body: Uint8Array = JPEG) =>
    vi.fn(async () => new Response(body as BodyInit, { status: 200, headers: { 'content-type': 'image/jpeg', ...headers } }));
  const get = async (send: ReturnType<typeof vi.fn>, over: object = {}) => fetchGrantedPhoto({ path: PHOTO, token: await grantOf(),
    objectUrl, fetch: send as never, ...over });

  it('asks R2 with the presigned query on the photo\'s own URL, no redirects, and passes the JPEG on', async () => {
    const send = jpeg();
    expect(await get(send)).toEqual({ ok: true, bytes: Buffer.from(JPEG) });
    const [url, init] = send.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.origin + url.pathname).toBe(`${R2.endpoint}/graylum-test/${CHAT_PHOTO_BUCKET}/${PHOTO}`);
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    expect(init).toMatchObject({ redirect: 'error', cache: 'no-store' });
  });

  it('no token, a bad token, an extra parameter, another folder\'s name or a strange path: R2 is not asked', async () => {
    const token = await grantOf();
    const extra = Buffer.from(`${Buffer.from(token, 'base64url').toString()}&response-content-type=text%2Fhtml`).toString('base64url');
    for (const over of [{ token: null }, { token: 'not-a-grant' }, { token: extra }, { path: null }, { path: '../profile-avatars/x.jpg' },
      { path: PHOTO.replace('.jpg', '.png') }, { path: `${PHOTO}?x=1` }]) {
      const send = jpeg();
      expect(await get(send, over), JSON.stringify(over)).toEqual({ ok: false, status: 404 });
      expect(send).not.toHaveBeenCalled();
    }
  });

  it('without R2 configured: unavailable', async () => {
    const send = jpeg();
    expect(await get(send, { objectUrl: () => null })).toEqual({ ok: false, status: 503 });
    expect(send).not.toHaveBeenCalled();
  });

  it('an expired or forged signature (R2 refuses), not a JPEG, too large, or unreachable: no photo', async () => {
    expect(await get(vi.fn(async () => new Response('<Error/>', { status: 403 })))).toEqual({ ok: false, status: 404 });
    expect(await get(jpeg({}, new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c])))).toEqual({ ok: false, status: 502 });
    expect(await get(jpeg({ 'content-length': String(CHAT_PHOTO_MAX_BYTES + 1) }))).toEqual({ ok: false, status: 502 });
    expect(await get(jpeg({}, new Uint8Array(CHAT_PHOTO_MAX_BYTES + 1).fill(0xff)))).toEqual({ ok: false, status: 502 });
    expect(await get(vi.fn(async () => { throw new TypeError('redirect'); }))).toEqual({ ok: false, status: 502 });
  });
});
