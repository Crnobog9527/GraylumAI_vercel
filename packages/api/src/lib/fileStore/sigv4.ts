/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createHash, createHmac } from 'node:crypto';

/*
 * STORAGE-R2: AWS Signature Version 4 for the S3 API of Cloudflare R2, header-signed requests and presigned URLs.
 * Written here instead of adding a dependency: R2 needs only the S3 subset below, and the AWS documentation test
 * vectors (sigv4.test.ts) pin it.
 */
export type Credentials = { accessKeyId: string; secretAccessKey: string; region: string; service?: string };

const hex = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest();
/** RFC 3986 encoding as S3 expects: everything but unreserved characters. */
export const rfc3986 = (value: string) =>
  encodeURIComponent(value).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** `20130524T000000Z` */
export function amzDate(now: Date) {
  return now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** The path is encoded once, segment by segment (S3 does not double-encode). */
function canonicalPath(url: URL) {
  return url.pathname.split('/').map(segment => rfc3986(decodeURIComponent(segment))).join('/');
}

function canonicalQuery(params: [string, string][]) {
  return params.map(([k, v]) => [rfc3986(k), rfc3986(v)] as const)
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`).join('&');
}

function signature(input: { creds: Credentials; when: string; method: string; url: URL; query: [string, string][];
  headers: Record<string, string>; payloadHash: string }) {
  const { creds, when } = input;
  const day = when.slice(0, 8);
  const scope = `${day}/${creds.region}/${creds.service ?? 's3'}/aws4_request`;
  const names = Object.keys(input.headers).map(name => name.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(input.headers).map(([k, v]) => [k.toLowerCase(), v]));
  const signedHeaders = names.join(';');
  const canonical = [input.method, canonicalPath(input.url), canonicalQuery(input.query),
    names.map(name => `${name}:${String(lower[name]).trim().replace(/\s+/g, ' ')}\n`).join(''),
    signedHeaders, input.payloadHash].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', when, scope, hex(canonical)].join('\n');
  let key = hmac(`AWS4${creds.secretAccessKey}`, day);
  for (const part of [creds.region, creds.service ?? 's3', 'aws4_request']) key = hmac(key, part);
  return { scope, signedHeaders, signature: createHmac('sha256', key).update(toSign).digest('hex') };
}

/** Headers for a request signed in the Authorization header. `headers` are the extra headers sent and signed. */
export function signRequest(input: { creds: Credentials; method: string; url: URL; headers?: Record<string, string>;
  body?: Uint8Array | string; now?: Date }): Record<string, string> {
  const when = amzDate(input.now ?? new Date());
  const payloadHash = hex(input.body ?? '');
  const headers = { ...input.headers, host: input.url.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': when };
  const query = [...input.url.searchParams.entries()];
  const signed = signature({ creds: input.creds, when, method: input.method, url: input.url, query, headers, payloadHash });
  // fetch sets Host itself from the URL; it is signed, never sent as a header.
  const sent: Record<string, string> = { ...headers };
  delete sent.host;
  return { ...sent, authorization: `AWS4-HMAC-SHA256 Credential=${input.creds.accessKeyId}/${signed.scope}, `
    + `SignedHeaders=${signed.signedHeaders}, Signature=${signed.signature}` };
}

/** A presigned URL. Headers in `headers` are part of the signature: the client must send exactly them. */
export function presignUrl(input: { creds: Credentials; method: string; url: URL; expiresSeconds: number;
  headers?: Record<string, string>; now?: Date }): string {
  if (!Number.isInteger(input.expiresSeconds) || input.expiresSeconds < 1 || input.expiresSeconds > 604_800) {
    throw new Error('FILE_STORE_PRESIGN_INVALID');
  }
  const when = amzDate(input.now ?? new Date());
  const headers = { ...input.headers, host: input.url.host };
  const names = Object.keys(headers).map(name => name.toLowerCase()).sort().join(';');
  const url = new URL(input.url);
  const query: [string, string][] = [...url.searchParams.entries(),
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${input.creds.accessKeyId}/${when.slice(0, 8)}/${input.creds.region}/${input.creds.service ?? 's3'}/aws4_request`],
    ['X-Amz-Date', when], ['X-Amz-Expires', String(input.expiresSeconds)], ['X-Amz-SignedHeaders', names]];
  const signed = signature({ creds: input.creds, when, method: input.method, url, query, headers, payloadHash: 'UNSIGNED-PAYLOAD' });
  url.search = `${canonicalQuery(query)}&X-Amz-Signature=${signed.signature}`;
  return url.toString();
}
