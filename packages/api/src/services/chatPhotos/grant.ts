/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { fileObjectUrl, storageFor } from '../../lib/fileStore';
import { swallow } from '../../lib/swallow';
import { CHAT_PHOTO_BUCKET, CHAT_PHOTO_MAX_BYTES, isChatPhotoPath, isJpeg } from './photos';

/*
 * INTEGRATION-SHOTVIVA: how Shotviva reads one chat photo to make an image from it (Owner 2026-11-13: "照片只有本人能看；交给
 * Shotviva 出图时只给几分钟有效的临时地址"). Shotviva fetches an https address whose host is on its exact allowlist (Graylum's own
 * hosts), refuses redirects and takes one image. So the address is a Graylum route carrying the query of an R2 presigned GET
 * valid for PHOTO_GRANT_SECONDS (STORAGE-R2): R2 itself checks its signature, path and expiry. No new secret.
 */
export const PHOTO_GRANT_SECONDS = 300;
export const PHOTO_SHARED_ROUTE = '/api/chat-photos/shared';
/** The presigned query: exactly these parameters, header-free (host only) and with a 64-hex signature. */
const GRANT_PARAMS = ['X-Amz-Algorithm', 'X-Amz-Credential', 'X-Amz-Date', 'X-Amz-Expires', 'X-Amz-SignedHeaders', 'X-Amz-Signature'];
const TOKEN = /^[A-Za-z0-9_-]{40,2048}$/;

type Result<T> = { data: T; error: unknown };
/** Any service client (the files are in R2); a test passes `fileStorage` with createSignedUrl. */
export type GrantClient = object;

function grantQuery(query: string): URLSearchParams | null {
  const params = new URLSearchParams(query);
  const keys = [...params.keys()];
  if (keys.length !== GRANT_PARAMS.length || GRANT_PARAMS.some(key => params.getAll(key).length !== 1)) return null;
  if (params.get('X-Amz-Algorithm') !== 'AWS4-HMAC-SHA256' || params.get('X-Amz-SignedHeaders') !== 'host'
    || !/^[0-9a-f]{64}$/.test(params.get('X-Amz-Signature') ?? '')
    || Number(params.get('X-Amz-Expires')) > PHOTO_GRANT_SECONDS) return null;
  return params;
}

/** The address Shotviva fetches one of this conversation's photos from: this Graylum origin (https only) and the presigned
 * query valid for PHOTO_GRANT_SECONDS. null when the photo is not this account's and conversation's, or R2 cannot sign it. */
export async function photoGrantUrl(input: { client: GrantClient; appOrigin: string; profileId: string; sessionId: string;
  path: string }): Promise<string | null> {
  if (!isChatPhotoPath(input.path, input.profileId, input.sessionId)) return null;
  let origin: URL;
  try { origin = new URL(input.appOrigin); } catch { return null; }
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search) return null;
  let signed: Result<{ signedUrl: string } | null> | null;
  try {
    signed = await swallow('chat_photo_sign_failed',
      storageFor(input.client).from(CHAT_PHOTO_BUCKET).createSignedUrl(input.path, PHOTO_GRANT_SECONDS), null);
  } catch { return null; }
  if (!signed || signed.error || !signed.data?.signedUrl) return null;
  let query: URLSearchParams | null;
  try { query = grantQuery(new URL(signed.data.signedUrl).search); } catch { query = null; }
  if (!query) return null;
  const url = new URL(PHOTO_SHARED_ROUTE, origin);
  url.searchParams.set('p', input.path);
  url.searchParams.set('t', Buffer.from(query.toString()).toString('base64url'));
  return url.toString();
}

/** The route behind photoGrantUrl: rebuilds the presigned R2 URL of the photo, and R2 checks its signature (which covers the
 * path), and its expiry. Only this folder and names the service writes; no redirects; a JPEG within the cap; 404 for anything
 * R2 refuses. */
export async function fetchGrantedPhoto(input: { path: string | null; token: string | null;
  objectUrl?: (kind: string, path: string) => URL | null; fetch?: typeof fetch }):
  Promise<{ ok: true; bytes: Uint8Array } | { ok: false; status: 404 | 502 | 503 }> {
  if (!input.path || !input.token || !isChatPhotoPath(input.path) || !TOKEN.test(input.token)) return { ok: false, status: 404 };
  const query = grantQuery(Buffer.from(input.token, 'base64url').toString('utf8'));
  if (!query) return { ok: false, status: 404 };
  const target = (input.objectUrl ?? fileObjectUrl)(CHAT_PHOTO_BUCKET, input.path);
  if (!target) return { ok: false, status: 503 };
  target.search = query.toString();
  let response: Response;
  try {
    response = await (input.fetch ?? fetch)(target, { headers: { 'Accept-Encoding': 'identity' }, redirect: 'error', cache: 'no-store',
      signal: AbortSignal.timeout(10_000) });
  } catch { return { ok: false, status: 502 }; }
  if (!response.ok || !response.body) {
    if (response.body) await swallow('chat_photo_body_cancel_failed', response.body.cancel(), undefined);
    return { ok: false, status: 404 };
  }
  if (Number(response.headers.get('content-length')) > CHAT_PHOTO_MAX_BYTES) {
    await swallow('chat_photo_body_cancel_failed', response.body.cancel(), undefined);
    return { ok: false, status: 502 };
  }
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > CHAT_PHOTO_MAX_BYTES) { await reader.cancel(); return { ok: false, status: 502 }; }
      parts.push(next.value);
    }
  } catch { return { ok: false, status: 502 }; }
  const bytes = Buffer.concat(parts);
  return isJpeg(bytes) ? { ok: true, bytes } : { ok: false, status: 502 };
}
