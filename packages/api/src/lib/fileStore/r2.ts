/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { swallow } from '../swallow';
import { presignUrl, rfc3986, signRequest, type Credentials } from './sigv4';

/*
 * STORAGE-R2 (Owner 2026-12-20: 网站留 Vercel，文件全搬 R2): the one bucket of this environment on Cloudflare R2, through
 * its S3 API. Only the service holds the key; browsers get presigned URLs for one object and one method.
 */
export type R2Config = { endpoint: string; bucket: string; creds: Credentials };
export type ListedObject = { key: string; size: number; lastModified: string };
export type ListPage = { objects: ListedObject[]; prefixes: string[]; truncated: boolean; nextToken: string | null };

const BUCKET = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const ACCOUNT = /^[0-9a-f]{32}$/;

/** From R2_* (set by the Owner per environment). R2_ENDPOINT only for a local stand-in (http://127.0.0.1:…). null when unset. */
export function r2ConfigFromEnv(env: Record<string, string | undefined> = process.env): R2Config | null {
  const account = env.R2_ACCOUNT_ID?.trim(), bucket = env.R2_BUCKET?.trim();
  const accessKeyId = env.R2_ACCESS_KEY_ID?.trim(), secretAccessKey = env.R2_SECRET_ACCESS_KEY?.trim();
  if (!bucket || !accessKeyId || !secretAccessKey || !BUCKET.test(bucket)) return null;
  let endpoint: string;
  if (env.R2_ENDPOINT) {
    const url = new URL(env.R2_ENDPOINT);
    const local = url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
    if (!local && url.protocol !== 'https:') return null;
    endpoint = url.origin;
  } else {
    if (!account || !ACCOUNT.test(account)) return null;
    endpoint = `https://${account}.r2.cloudflarestorage.com`;
  }
  return { endpoint, bucket, creds: { accessKeyId, secretAccessKey, region: 'auto', service: 's3' } };
}

const decodeXml = (value: string) => value.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-f]+);/gi, (_, entity: string) => {
  const named: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
  if (named[entity.toLowerCase()]) return named[entity.toLowerCase()]!;
  return String.fromCodePoint(entity[1]?.toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10));
});
const tag = (xml: string, name: string) => {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return match ? decodeXml(match[1]!) : null;
};
const blocks = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'g'))].map(m => m[1]!);

/** A ListObjectsV2 response. Anything malformed throws instead of reading as an empty listing. */
export function parseListing(xml: string): ListPage {
  if (!/<ListBucketResult[\s>]/.test(xml)) throw new Error('FILE_STORE_LIST_INVALID');
  const objects = blocks(xml, 'Contents').map(block => {
    const key = tag(block, 'Key'), size = Number(tag(block, 'Size')), lastModified = tag(block, 'LastModified');
    if (!key || !Number.isSafeInteger(size) || size < 0 || !lastModified || Number.isNaN(Date.parse(lastModified))) {
      throw new Error('FILE_STORE_LIST_INVALID');
    }
    return { key, size, lastModified };
  });
  const prefixes = blocks(xml, 'CommonPrefixes').map(block => tag(block, 'Prefix') ?? '');
  const truncated = tag(xml, 'IsTruncated') === 'true';
  const nextToken = tag(xml, 'NextContinuationToken');
  if (prefixes.some(prefix => !prefix) || truncated && !nextToken) throw new Error('FILE_STORE_LIST_INVALID');
  return { objects, prefixes, truncated, nextToken: truncated ? nextToken : null };
}

export class FileStoreError extends Error {
  constructor(readonly status: number, code = 'FILE_STORE_FAILED') { super(code); }
}

export function r2Client(config: R2Config, deps: { fetch?: typeof fetch; now?: () => Date } = {}) {
  const send = deps.fetch ?? fetch;
  const objectUrl = (key: string) => {
    if (!key || key.startsWith('/') || key.split('/').some(part => part === '' || part === '.' || part === '..')) {
      throw new FileStoreError(400, 'FILE_STORE_KEY_INVALID');
    }
    return new URL(`/${config.bucket}/${key.split('/').map(rfc3986).join('/')}`, config.endpoint);
  };
  const request = async (method: string, url: URL, init: { headers?: Record<string, string>; body?: Uint8Array;
    timeoutMs?: number; signal?: AbortSignal } = {}) => {
    // `identity`: R2 gzips text objects for a client that accepts it (Node's fetch does by default), and then answers HEAD
    // without Content-Length, so a text file would read as 0 bytes. Ask for the stored bytes as they are.
    const headers = signRequest({ creds: config.creds, method, url, headers: { 'accept-encoding': 'identity', ...init.headers },
      body: init.body, now: deps.now?.() });
    const timeout = AbortSignal.timeout(init.timeoutMs ?? 15_000);
    return send(url, { method, headers, body: init.body as BodyInit | undefined, redirect: 'error', cache: 'no-store',
      signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
  };
  const drop = async (response: Response) => {
    if (response.body) await swallow('file_store_body_cancel_failed', response.body.cancel(), undefined);
  };
  return {
    config,
    async put(key: string, body: Uint8Array, options: { contentType: string; cacheControl?: string; ifNoneMatch?: boolean }) {
      const headers: Record<string, string> = { 'content-type': options.contentType };
      if (options.cacheControl) headers['cache-control'] = options.cacheControl;
      if (options.ifNoneMatch) headers['if-none-match'] = '*';
      const response = await request('PUT', objectUrl(key), { headers, body, timeoutMs: 30_000 });
      await drop(response);
      if (!response.ok) throw new FileStoreError(response.status, response.status === 412 ? 'FILE_STORE_EXISTS' : 'FILE_STORE_FAILED');
    },
    async get(key: string) {
      const response = await request('GET', objectUrl(key), { timeoutMs: 30_000 });
      if (!response.ok) { await drop(response); throw new FileStoreError(response.status); }
      return new Blob([await response.arrayBuffer()], { type: response.headers.get('content-type') ?? 'application/octet-stream' });
    },
    /** null when the object is absent (404); throws on any other failure. */
    async head(key: string) {
      const response = await request('HEAD', objectUrl(key));
      await drop(response);
      if (response.status === 404) return null;
      if (!response.ok) throw new FileStoreError(response.status);
      const size = Number(response.headers.get('content-length'));
      if (!Number.isSafeInteger(size) || size < 0) throw new FileStoreError(502, 'FILE_STORE_HEAD_INVALID');
      return { size, contentType: response.headers.get('content-type'), lastModified: response.headers.get('last-modified') };
    },
    /** Deleting an absent object succeeds (S3 semantics). */
    async delete(key: string) {
      const response = await request('DELETE', objectUrl(key));
      await drop(response);
      if (!response.ok && response.status !== 404) throw new FileStoreError(response.status);
    },
    async list(input: { prefix: string; delimiter?: string; maxKeys?: number; token?: string | null; startAfter?: string;
      signal?: AbortSignal }): Promise<ListPage> {
      const url = new URL(`/${config.bucket}`, config.endpoint);
      url.searchParams.set('list-type', '2');
      url.searchParams.set('prefix', input.prefix);
      url.searchParams.set('max-keys', String(input.maxKeys ?? 1000));
      if (input.delimiter) url.searchParams.set('delimiter', input.delimiter);
      if (input.token) url.searchParams.set('continuation-token', input.token);
      if (input.startAfter) url.searchParams.set('start-after', input.startAfter);
      const response = await request('GET', url, { signal: input.signal });
      if (!response.ok) { await drop(response); throw new FileStoreError(response.status); }
      return parseListing(await response.text());
    },
    presignGet(key: string, expiresSeconds: number, options: { contentDisposition?: string } = {}) {
      const url = objectUrl(key);
      if (options.contentDisposition) url.searchParams.set('response-content-disposition', options.contentDisposition);
      return presignUrl({ creds: config.creds, method: 'GET', url, expiresSeconds, now: deps.now?.() });
    },
    /** The client must send `If-None-Match: *` (signed): the URL can create the object once and never overwrite it. */
    presignCreate(key: string, expiresSeconds: number) {
      return presignUrl({ creds: config.creds, method: 'PUT', url: objectUrl(key), expiresSeconds,
        headers: { 'if-none-match': '*' }, now: deps.now?.() });
    },
    /** The object URL a presigned GET of `key` points at, for checking a returned URL. */
    objectUrl,
  };
}
export type R2Client = ReturnType<typeof r2Client>;
