/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { FileStoreError, r2Client, r2ConfigFromEnv, type R2Client } from './r2';

/*
 * STORAGE-R2: every user file lives in this environment's one R2 bucket, one top folder per kind ("library-documents/",
 * "chat-photos/", "profile-avatars/", "ticket-attachments/", and "avatar-video/"). `fileStorage().from(kind)`
 * answers with the same shapes the Supabase Storage SDK did ({ data, error }, never throws), so the callers and their
 * checks did not change. A test passes its own stand-in as `client.fileStorage`; a real client never has one.
 */
type Result<T> = { data: T; error: null } | { data: null; error: Error };
const ok = <T>(data: T): Result<T> => ({ data, error: null });
const fail = (error: unknown): Result<never> => ({ data: null,
  error: error instanceof Error ? error : new Error('FILE_STORE_FAILED') });

/** The folders that exist. A new kind of file is added here and to account erasure (scripts/tests/erasure-storage-buckets). */
export const FILE_KINDS = ['library-documents', 'chat-photos', 'profile-avatars', 'ticket-attachments', 'avatar-video'] as const;
export type FileKind = typeof FILE_KINDS[number];

type ListOptions = { limit?: number; offset?: number; sortBy?: { column: string; order: string }; search?: string };
type ListV2Options = { prefix?: string; limit?: number; cursor?: string; startAfter?: string; with_delimiter?: boolean;
  sortBy?: { column: string; order: string } };

/** The Supabase-shaped API of one folder. Paths are relative to the folder, as Supabase paths were relative to a bucket. */
export function folder(client: R2Client, kind: string) {
  if (!(FILE_KINDS as readonly string[]).includes(kind)) throw new FileStoreError(400, 'FILE_STORE_KIND_UNKNOWN');
  const root = `${kind}/`;
  const key = (path: string) => root + path;
  const relative = (fullKey: string) => {
    if (!fullKey.startsWith(root)) throw new FileStoreError(502, 'FILE_STORE_LIST_INVALID');
    return fullKey.slice(root.length);
  };
  return {
    async upload(path: string, body: Uint8Array | Blob, options: { contentType?: string; upsert?: boolean; cacheControl?: string } = {}) {
      try {
        const bytes = body instanceof Uint8Array ? body : new Uint8Array(await body.arrayBuffer());
        const cacheControl = options.cacheControl && /^\d+$/.test(options.cacheControl)
          ? `max-age=${options.cacheControl}` : options.cacheControl;
        await client.put(key(path), bytes, { contentType: options.contentType ?? 'application/octet-stream', cacheControl,
          ifNoneMatch: options.upsert !== true });
        return ok({ path });
      } catch (error) { return fail(error); }
    },
    async download(path: string) {
      try { return ok(await client.get(key(path))); } catch (error) { return fail(error); }
    },
    async info(path: string) {
      try {
        const head = await client.head(key(path));
        return head ? ok({ name: path, size: head.size, contentType: head.contentType, lastModified: head.lastModified })
          : fail(new FileStoreError(404, 'FILE_STORE_NOT_FOUND'));
      } catch (error) { return fail(error); }
    },
    /** Deletes each path (an absent one counts as deleted, as the end state is the same). */
    async remove(paths: string[]) {
      try {
        for (let index = 0; index < paths.length; index += 10) {
          await Promise.all(paths.slice(index, index + 10).map(path => client.delete(key(path))));
        }
        return ok(paths.map(name => ({ name })));
      } catch (error) { return fail(error); }
    },
    /** Supabase `list`: the entries directly inside folder `prefix` whose names start with `search`, by name. Folders have
     * no id. Offsets are read through, so this is for the small listings it served (a few hundred names). */
    async list(prefix = '', options: ListOptions = {}) {
      try {
        if (options.sortBy && (options.sortBy.column !== 'name' || options.sortBy.order !== 'asc')) {
          throw new FileStoreError(400, 'FILE_STORE_SORT_UNSUPPORTED');
        }
        const dir = prefix ? `${key(prefix.replace(/\/+$/, ''))}/` : root;
        const limit = options.limit ?? 100, offset = options.offset ?? 0;
        const rows: { name: string; id: string | null; created_at?: string; metadata?: { size: number } }[] = [];
        let token: string | null = null;
        do {
          const page = await client.list({ prefix: dir + (options.search ?? ''), delimiter: '/', token });
          rows.push(...page.objects.map(o => ({ name: o.key.slice(dir.length), id: o.key, created_at: o.lastModified,
            metadata: { size: o.size } })), ...page.prefixes.map(p => ({ name: p.slice(dir.length).replace(/\/$/, ''), id: null })));
          token = page.nextToken;
        } while (token && rows.length < offset + limit);
        const unique = [...new Map(rows.map(row => [row.name, row])).values()];
        unique.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        return ok(unique.slice(offset, offset + limit));
      } catch (error) { return fail(error); }
    },
    /** Supabase `listV2` without delimiter: every object under `prefix`, by name, with an opaque continuation cursor. */
    async listV2(options: ListV2Options = {}, request: { signal?: AbortSignal; cache?: string } = {}) {
      try {
        if (options.with_delimiter || options.sortBy && (options.sortBy.column !== 'name' || options.sortBy.order !== 'asc')) {
          throw new FileStoreError(400, 'FILE_STORE_LIST_UNSUPPORTED');
        }
        // `startAfter` (an R2 extension; a relative path) resumes after a known name, whatever service issued the old cursor.
        const page = await client.list({ prefix: key(options.prefix ?? ''), maxKeys: options.limit ?? 1000,
          token: options.cursor ?? null, startAfter: options.startAfter ? key(options.startAfter) : undefined, signal: request.signal });
        if (page.prefixes.length) throw new FileStoreError(502, 'FILE_STORE_LIST_INVALID');
        return ok({ hasNext: page.truncated, nextCursor: page.nextToken, folders: [] as unknown[],
          objects: page.objects.map(o => ({ key: relative(o.key), name: relative(o.key), id: o.key, created_at: o.lastModified,
            metadata: { size: o.size } })) });
      } catch (error) { return fail(error); }
    },
    /** Up to `limit` objects after `startAfter` (a relative path; '' for the start), by name, with their store time. */
    async listFrom(options: { startAfter: string; limit: number }) {
      try {
        const page = await client.list({ prefix: root, maxKeys: Math.min(Math.max(options.limit, 1), 1000),
          startAfter: options.startAfter ? key(options.startAfter) : undefined });
        return ok({ objects: page.objects.map(o => ({ name: relative(o.key), createdAt: o.lastModified, size: o.size })),
          truncated: page.truncated });
      } catch (error) { return fail(error); }
    },
    /** A presigned GET. `download`: the name the browser saves it under (attachment); otherwise shown inline. */
    async createSignedUrl(path: string, expiresIn: number, options: { download?: string } = {}) {
      try {
        const contentDisposition = options.download === undefined ? undefined
          : `attachment; filename*=UTF-8''${encodeURIComponent(options.download)}`;
        return ok({ signedUrl: client.presignGet(key(path), expiresIn, { contentDisposition }) });
      } catch (error) { return fail(error); }
    },
    /** A presigned PUT that can create `path` once (the browser must send `If-None-Match: *`), valid two hours, as before. */
    async createSignedUploadUrl(path: string, options: { upsert?: false } = {}) {
      try {
        if (options.upsert) throw new FileStoreError(400, 'FILE_STORE_UPSERT_UNSUPPORTED');
        return ok({ signedUrl: client.presignCreate(key(path), SIGNED_UPLOAD_SECONDS), token: '', path });
      } catch (error) { return fail(error); }
    },
  };
}
export type FileFolder = ReturnType<typeof folder>;
export type FileStorage = { from(kind: string): FileFolder };

/** Library signed uploads, as Supabase's: two hours, inside the 3-hour-5-minute reservation guard window
 * (library_upload_begin), so an upload can never land after cleanup or erasure has observed the path absent. */
export const SIGNED_UPLOAD_SECONDS = 2 * 60 * 60;

let cached: { signature: string; storage: FileStorage } | null = null;
const unconfigured = (): never => { throw new FileStoreError(503, 'FILE_STORE_UNCONFIGURED'); };
const UNCONFIGURED = { config: null, put: unconfigured, get: unconfigured, head: unconfigured, delete: unconfigured,
  list: unconfigured, presignGet: unconfigured, presignCreate: unconfigured, objectUrl: unconfigured } as unknown as R2Client;
/** This environment's file storage. Without R2_* every call answers FILE_STORE_UNCONFIGURED (callers treat it as storage
 * down), never throws. */
export function fileStorage(env: Record<string, string | undefined> = process.env): FileStorage {
  const config = r2ConfigFromEnv(env);
  if (!config) return { from: kind => folder(UNCONFIGURED, kind) };
  const signature = `${config.endpoint}|${config.bucket}|${config.creds.accessKeyId}`;
  if (cached?.signature !== signature) {
    const client = r2Client(config);
    cached = { signature, storage: { from: kind => folder(client, kind) } };
  }
  return cached.storage;
}

/** The storage a service uses with `client`: the test's stand-in when it passed one, otherwise R2. */
export function storageFor(client: unknown): FileStorage {
  const injected = client && typeof client === 'object' ? (client as { fileStorage?: FileStorage }).fileStorage : undefined;
  return injected ?? fileStorage();
}

/** The origin presigned URLs point at (for the page's Content-Security-Policy and the browser's URL check). */
export function fileStoreOrigin(env: Record<string, string | undefined> = process.env): string | null {
  return r2ConfigFromEnv(env)?.endpoint ?? null;
}

type Scanned = { name: string; createdAt: string; size: number };
type ListFrom = { listFrom(options: { startAfter: string; limit: number }): PromiseLike<{ data: { objects: Scanned[];
  truncated: boolean } | null; error: unknown }> };
/** For the orphan sweeps: up to `max` objects of a folder after `after` (a relative path; '' for the start), by name, and
 * where the next run goes on (the last name, or '' once the end is reached, so the scan wraps around). The caller keeps
 * `next` between runs, so every object, including deep inside one account's folder, is looked at in turn. Throws on a
 * failed listing. */
export async function scanFolder(bucket: ListFrom, options: { after: string; max: number }):
  Promise<{ objects: Scanned[]; next: string }> {
  const objects: Scanned[] = [];
  let after = options.after;
  while (objects.length < options.max) {
    const page = await bucket.listFrom({ startAfter: after, limit: Math.min(1000, options.max - objects.length) });
    if (page.error || !page.data) throw new Error('FILE_STORE_LIST_FAILED');
    objects.push(...page.data.objects);
    const last = page.data.objects.at(-1);
    if (!page.data.truncated || !last) return { objects, next: '' };
    after = last.name;
  }
  return { objects, next: objects.at(-1)?.name ?? '' };
}

/** The unsigned URL of a file in this environment's bucket (a presigned query is added by the caller), or null without R2. */
export function fileObjectUrl(kind: string, path: string, env: Record<string, string | undefined> = process.env): URL | null {
  if (!(FILE_KINDS as readonly string[]).includes(kind)) return null;
  const config = r2ConfigFromEnv(env);
  return config ? r2Client(config).objectUrl(`${kind}/${path}`) : null;
}
