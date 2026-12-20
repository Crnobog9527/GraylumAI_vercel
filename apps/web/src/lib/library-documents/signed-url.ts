/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */

/** STORAGE-R2: the account-scoped S3 host of Cloudflare R2 (`<32-hex account id>.r2.cloudflarestorage.com`). */
const R2_HOST = /^[0-9a-f]{32}\.r2\.cloudflarestorage\.com$/;
const BUCKET_PATH = /^\/[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\/library-documents\/[^?#]+$/;

/**
 * Library links come from the server, but the page still only follows presigned R2 URLs of a library file (never another
 * site, never javascript: or data: URLs). An upload URL must be a create-once PUT signature (If-None-Match signed in).
 * A local run's stand-in is served over http from localhost only.
 */
export function isSignedStorageUrl(value: unknown, kind: 'read' | 'upload' = 'read') {
  if (typeof value !== 'string') return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
  if (!local && (url.protocol !== 'https:' || !R2_HOST.test(url.hostname) || url.port)) return false;
  if (url.username || url.password || url.hash || !BUCKET_PATH.test(url.pathname)) return false;
  const signed = url.searchParams.get('X-Amz-SignedHeaders')?.split(';') ?? [];
  if (!/^[0-9a-f]{64}$/.test(url.searchParams.get('X-Amz-Signature') ?? '') || !signed.includes('host')) return false;
  return kind === 'upload' ? signed.includes('if-none-match') : !signed.includes('if-none-match');
}

/** Starts a browser download from a short-lived signed URL without leaving the page. */
export function startDownload(url: string) {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.rel = 'noopener noreferrer';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}
