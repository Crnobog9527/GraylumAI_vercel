/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import { FILE_KINDS, fileObjectUrl, fileStorage, folder, scanFolder, storageFor } from './index';
import { parseListing, r2Client, r2ConfigFromEnv } from './r2';

const ENV = { R2_ACCOUNT_ID: '0123456789abcdef0123456789abcdef', R2_BUCKET: 'graylum-test', R2_ACCESS_KEY_ID: 'test-id',
  R2_SECRET_ACCESS_KEY: 'test-secret' };
const HOST = 'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com';
const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** An in-memory S3 bucket answering the requests the R2 client sends (path-style, ListObjectsV2), every one signed. */
function fakeR2(pageSize = 1000) {
  const objects = new Map<string, { body: Uint8Array; type: string; at: string }>();
  const fetcher = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    expect(headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 Credential=test-id\/\d{8}\/auto\/s3\/aws4_request, /);
    expect(init?.redirect).toBe('error');
    const [, bucket, ...rest] = url.pathname.split('/');
    expect(bucket).toBe('graylum-test');
    const key = rest.map(decodeURIComponent).join('/');
    const method = init?.method ?? 'GET';
    if (method === 'GET' && !key) {
      const prefix = url.searchParams.get('prefix') ?? '', delimiter = url.searchParams.get('delimiter');
      const after = url.searchParams.get('continuation-token') ?? url.searchParams.get('start-after') ?? '';
      const max = Math.min(Number(url.searchParams.get('max-keys') ?? 1000), pageSize);
      // Objects and folders in one name order, paged together as S3 does.
      const entries = new Map<string, 'key' | 'prefix'>();
      for (const name of [...objects.keys()].sort()) {
        if (!name.startsWith(prefix)) continue;
        const cut = delimiter ? name.indexOf(delimiter, prefix.length) : -1;
        if (cut >= 0) entries.set(name.slice(0, cut + 1), 'prefix'); else entries.set(name, 'key');
      }
      const ordered = [...entries].filter(([name]) => name > after).sort(([a], [b]) => (a < b ? -1 : 1));
      const page = ordered.slice(0, max), truncated = ordered.length > max;
      return new Response(`<?xml version="1.0"?><ListBucketResult><IsTruncated>${truncated}</IsTruncated>${
        page.filter(([, kind]) => kind === 'key').map(([k]) => `<Contents><Key>${xml(k)}</Key><LastModified>${
          objects.get(k)!.at}</LastModified><Size>${objects.get(k)!.body.byteLength}</Size></Contents>`).join('')}${
        page.filter(([, kind]) => kind === 'prefix').map(([p]) => `<CommonPrefixes><Prefix>${xml(p)}</Prefix></CommonPrefixes>`).join('')}${
        truncated ? `<NextContinuationToken>${xml(page.at(-1)![0])}</NextContinuationToken>` : ''}</ListBucketResult>`);
    }
    const found = objects.get(key);
    if (method === 'PUT') {
      if (headers.get('if-none-match') === '*' && found) return new Response('<Error/>', { status: 412 });
      objects.set(key, { body: new Uint8Array(init!.body as Uint8Array), type: headers.get('content-type') ?? '',
        at: new Date().toISOString() });
      return new Response(null, { status: 200 });
    }
    if (method === 'DELETE') { objects.delete(key); return new Response(null, { status: 204 }); }
    if (!found) return new Response(method === 'HEAD' ? null : '<Error/>', { status: 404 });
    // As R2 does: a text object is gzipped for a client that accepts it, and HEAD then has no Content-Length.
    const gzip = found.type.startsWith('text/') && headers.get('accept-encoding') !== 'identity';
    const head: Record<string, string> = gzip ? { 'content-type': found.type, 'content-encoding': 'gzip' }
      : { 'content-length': String(found.body.byteLength), 'content-type': found.type };
    return new Response(method === 'HEAD' ? null : found.body as BodyInit, { status: 200, headers: head });
  });
  const client = r2Client(r2ConfigFromEnv(ENV)!, { fetch: fetcher as typeof fetch });
  return { objects, fetcher, from: (kind: string) => folder(client, kind) };
}

describe('R2 configuration', () => {
  it('is complete or absent; the endpoint is the account host unless a local stand-in is named', () => {
    expect(r2ConfigFromEnv(ENV)).toMatchObject({ endpoint: HOST, bucket: 'graylum-test', creds: { region: 'auto' } });
    for (const missing of ['R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_ACCOUNT_ID'])
      expect(r2ConfigFromEnv({ ...ENV, [missing]: '' }), missing).toBeNull();
    expect(r2ConfigFromEnv({ ...ENV, R2_ACCOUNT_ID: 'not-hex' })).toBeNull();
    expect(r2ConfigFromEnv({ ...ENV, R2_BUCKET: 'Bad_Name' })).toBeNull();
    expect(r2ConfigFromEnv({ ...ENV, R2_ENDPOINT: 'http://127.0.0.1:9000' })?.endpoint).toBe('http://127.0.0.1:9000');
    expect(r2ConfigFromEnv({ ...ENV, R2_ENDPOINT: 'http://10.0.0.1:9000' })).toBeNull();
  });

  it('without R2 every call answers FILE_STORE_UNCONFIGURED and nothing throws', async () => {
    const bucket = fileStorage({}).from('chat-photos');
    expect((await bucket.upload('a/b.jpg', new Uint8Array([1]))).error?.message).toBe('FILE_STORE_UNCONFIGURED');
    expect((await bucket.createSignedUrl('a/b.jpg', 60)).error?.message).toBe('FILE_STORE_UNCONFIGURED');
    expect(fileObjectUrl('chat-photos', 'a/b.jpg', {})).toBeNull();
  });

  it('a test stand-in passed as fileStorage wins; a real client gets R2', () => {
    const stand = { from: vi.fn() };
    expect(storageFor({ fileStorage: stand })).toBe(stand);
    expect(storageFor({ rpc: () => undefined })).not.toBe(stand);
  });

  it('only the known folders exist', () => {
    expect(FILE_KINDS).toEqual(['library-documents', 'chat-photos', 'profile-avatars', 'ticket-attachments', 'avatar-video']);
    expect(() => fakeR2().from('other')).toThrow('FILE_STORE_KIND_UNKNOWN');
    expect(fileObjectUrl('other', 'x', ENV)).toBeNull();
    expect(fileObjectUrl('chat-photos', 'a/b.jpg', ENV)?.toString()).toBe(`${HOST}/graylum-test/chat-photos/a/b.jpg`);
  });
});

describe('a folder answers as the Supabase Storage SDK did', () => {
  it('upload creates once and never overwrites; download, info and remove', async () => {
    const r2 = fakeR2(), b = r2.from('chat-photos');
    expect(await b.upload('p/one.jpg', new Uint8Array([1, 2, 3]), { contentType: 'image/jpeg', cacheControl: '3600' }))
      .toEqual({ data: { path: 'p/one.jpg' }, error: null });
    expect(r2.objects.has('chat-photos/p/one.jpg')).toBe(true);
    const put = new Headers(r2.fetcher.mock.calls[0]![1]!.headers);
    expect(put.get('cache-control')).toBe('max-age=3600');
    expect(put.get('if-none-match')).toBe('*');
    expect((await b.upload('p/one.jpg', new Uint8Array([9]))).error?.message).toBe('FILE_STORE_EXISTS');
    expect(new Uint8Array(await (await b.download('p/one.jpg')).data!.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect((await b.info('p/one.jpg')).data).toMatchObject({ size: 3, contentType: 'image/jpeg' });
    expect((await b.info('p/none.jpg')).error?.message).toBe('FILE_STORE_NOT_FOUND');
    expect(await b.remove(['p/one.jpg', 'p/none.jpg'])).toEqual({ data: [{ name: 'p/one.jpg' }, { name: 'p/none.jpg' }], error: null });
    expect(r2.objects.size).toBe(0);
  });

  it('reads the stored size of a text file (asks R2 for the bytes as stored, not gzipped)', async () => {
    const r2 = fakeR2(), b = r2.from('library-documents');
    await b.upload('u/d/text', new TextEncoder().encode('hello world'), { contentType: 'text/plain' });
    expect((await b.info('u/d/text')).data).toMatchObject({ size: 11, contentType: 'text/plain' });
    expect(new Headers(r2.fetcher.mock.calls.at(-1)![1]!.headers).get('accept-encoding')).toBe('identity');
  });

  it('refuses keys that could leave the folder', async () => {
    const b = fakeR2().from('chat-photos');
    for (const path of ['../x', 'a//b', '/a', 'a/./b']) expect((await b.upload(path, new Uint8Array([1]))).error).toBeTruthy();
  });

  it('list: the entries directly inside a folder starting with `search`, by name, folders without id, offset and limit', async () => {
    const r2 = fakeR2(2), b = r2.from('ticket-attachments');
    for (const name of ['u/c.png', 'u/a.png', 'u/b.png', 'u/sub/d.png', 'v/e.png']) await b.upload(name, new Uint8Array([1]));
    const listed = (await b.list('u', { limit: 10, offset: 0, sortBy: { column: 'name', order: 'asc' } })).data!;
    expect(listed.map(row => [row.name, row.id === null])).toEqual([['a.png', false], ['b.png', false], ['c.png', false], ['sub', true]]);
    expect(listed[0]).toMatchObject({ metadata: { size: 1 } });
    expect((await b.list('u', { limit: 2, offset: 1 })).data!.map(row => row.name)).toEqual(['b.png', 'c.png']);
    expect((await b.list('u', { limit: 5, search: 'b' })).data!.map(row => row.name)).toEqual(['b.png']);
    expect((await b.list('u', { sortBy: { column: 'created_at', order: 'asc' } })).error).toBeTruthy();
  });

  it('listV2: every object under a prefix with an opaque cursor, keys relative to the folder', async () => {
    const r2 = fakeR2(), b = r2.from('ticket-attachments');
    for (const name of ['u/a.png', 'u/b.png', 'u/c.png', 'w/d.png']) await b.upload(name, new Uint8Array([1]));
    const first = (await b.listV2({ prefix: 'u/', limit: 2 })).data!;
    expect(first).toMatchObject({ hasNext: true, folders: [], objects: [{ key: 'u/a.png', name: 'u/a.png' }, { key: 'u/b.png' }] });
    const second = (await b.listV2({ prefix: 'u/', limit: 2, cursor: first.nextCursor! })).data!;
    expect(second).toMatchObject({ hasNext: false, nextCursor: null, objects: [{ key: 'u/c.png' }] });
    expect((await b.listV2({ prefix: 'u/', startAfter: 'u/a.png' })).data!.objects.map(o => o.key)).toEqual(['u/b.png', 'u/c.png']);
    expect((await b.listV2({ with_delimiter: true })).error).toBeTruthy();
  });

  it('scanFolder goes on from where it stopped, into one account\'s folder, and wraps around at the end', async () => {
    const r2 = fakeR2(3), b = r2.from('chat-photos');
    // One account with many photos: a scan must reach the middle of its folder, not only its start.
    const names = Array.from({ length: 10 }, (_, i) => `aaaa/${String(i).padStart(2, '0')}.jpg`);
    for (const name of names) await b.upload(name, new Uint8Array([1]));
    const seen: string[] = [];
    let after = '';
    for (let run = 0; run < 3; run++) {
      const scan = await scanFolder(b, { after, max: 4 });
      seen.push(...scan.objects.map(row => row.name));
      after = scan.next;
    }
    expect(seen).toEqual(names);
    expect(after).toBe('');
    expect((await scanFolder(b, { after: '', max: 100 })).next).toBe('');
    r2.fetcher.mockResolvedValueOnce(new Response('<Error/>', { status: 500 }));
    await expect(scanFolder(b, { after: '', max: 4 })).rejects.toThrow('FILE_STORE_LIST_FAILED');
  });

  it('presigned GET (with a download name) and create-once PUT, and a failed request is an error result', async () => {
    const b = fakeR2().from('library-documents');
    const get = new URL((await b.createSignedUrl('u/d/original', 60, { download: '报告 1.pdf' })).data!.signedUrl);
    expect(get.origin + get.pathname).toBe(`${HOST}/graylum-test/library-documents/u/d/original`);
    expect(get.searchParams.get('response-content-disposition')).toBe(`attachment; filename*=UTF-8''${encodeURIComponent('报告 1.pdf')}`);
    expect(get.searchParams.get('X-Amz-Expires')).toBe('60');
    const put = new URL((await b.createSignedUploadUrl('u/d/original')).data!.signedUrl);
    expect(put.searchParams.get('X-Amz-SignedHeaders')).toBe('host;if-none-match');
    expect(put.searchParams.get('X-Amz-Expires')).toBe('7200');
    const r2 = fakeR2();
    r2.fetcher.mockResolvedValueOnce(new Response('<Error/>', { status: 500 }));
    expect((await r2.from('chat-photos').listV2({ prefix: 'u/' })).error).toBeTruthy();
  });
});

describe('ListObjectsV2 parsing', () => {
  it('reads keys, sizes, times, folders and the continuation; decodes XML entities', () => {
    expect(parseListing(`<ListBucketResult><IsTruncated>true</IsTruncated><Contents><Key>a&amp;b</Key><LastModified>2026-12-20T00:00:00.000Z</LastModified><Size>5</Size></Contents><CommonPrefixes><Prefix>d/</Prefix></CommonPrefixes><NextContinuationToken>t&#43;1</NextContinuationToken></ListBucketResult>`))
      .toEqual({ objects: [{ key: 'a&b', size: 5, lastModified: '2026-12-20T00:00:00.000Z' }], prefixes: ['d/'], truncated: true, nextToken: 't+1' });
  });
  it('anything malformed throws instead of reading as an empty listing', () => {
    for (const body of ['', '<Error><Code>AccessDenied</Code></Error>',
      '<ListBucketResult><IsTruncated>true</IsTruncated></ListBucketResult>',
      '<ListBucketResult><Contents><Key>a</Key><Size>x</Size><LastModified>2026-12-20T00:00:00Z</LastModified></Contents></ListBucketResult>',
      '<ListBucketResult><Contents><Size>1</Size><LastModified>2026-12-20T00:00:00Z</LastModified></Contents></ListBucketResult>']) {
      expect(() => parseListing(body), body).toThrow('FILE_STORE_LIST_INVALID');
    }
  });
});
