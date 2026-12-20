/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { randomUUID } from 'node:crypto';
import { storageFor } from '@repo/api/src/lib/fileStore';

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp',
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type RpcResult = { data: unknown; error: unknown };
type Listed = { name: string; created_at?: string; metadata?: { size?: number } };
export type UploadBucket = {
  upload(path: string, body: Uint8Array, options: { contentType: string; upsert: boolean }):
    Promise<{ data: { path: string } | null; error: unknown }>;
  remove(paths: string[]): Promise<{ data: unknown; error: unknown }>;
  list(prefix: string, options: { search?: string; limit: number }): Promise<{ data: Listed[] | null; error: unknown }>;
};
/** The service client's rpc; the files are in R2 (STORAGE-R2), a test passes its stand-in as `fileStorage`. */
export type UploadClient = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<RpcResult>;
  fileStorage?: { from(bucket: string): UploadBucket };
};
type Outcome = { status: 200; path: string } | { status: 400 | 403 | 429 | 503; error: string };
// Per-user limits enforced by ticket_upload_admit; the admission is refused before any byte is stored.
const LIMITS: Record<string, string> = {
  UPLOAD_RATE_LIMITED: '上传太快了，请稍等一分钟再试',
  UPLOAD_DAILY_COUNT: '24 小时内最多上传 20 个附件，请明天再试',
  UPLOAD_DAILY_BYTES: '24 小时内附件总大小最多 50MB，请明天再试',
};
function limitOf(error: unknown) {
  const message = error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
    ? error.message : '';
  return Object.keys(LIMITS).find(code => message.includes(code));
}
/** Most stored attachments one account's listing may hold; more is refused rather than counted short. */
const MAX_LISTED = 10_000;
/** The account's stored attachments of the last 24 hours (and of the last minute), from the R2 listing, for the limits. */
async function storedRecently(bucket: UploadBucket, profileId: string, now: number) {
  const listed = await bucket.list(profileId, { limit: MAX_LISTED });
  if (listed.error || !Array.isArray(listed.data) || listed.data.length >= MAX_LISTED) throw new Error('UPLOAD_PENDING');
  let count = 0, bytes = 0, minute = 0;
  for (const row of listed.data) {
    const at = Date.parse(row.created_at ?? '');
    const size = row.metadata?.size;
    if (Number.isNaN(at) || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) throw new Error('UPLOAD_PENDING');
    if (now - at >= 24 * 3_600_000) continue;
    count++; bytes += size;
    if (now - at < 60_000) minute++;
  }
  return { p_stored_count: count, p_stored_bytes: bytes, p_stored_minute: minute };
}
/** The other admissions in flight when this one was admitted (ticket_upload_admit), or null when the answer lacks them. */
function othersOf(data: object): { count: number; bytes: number; minute: number } | null {
  const others = 'others' in data ? data.others : null;
  if (!others || typeof others !== 'object') return null;
  const values = ['count', 'bytes', 'minute'].map(key => (others as Record<string, unknown>)[key]);
  if (!values.every(value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)) return null;
  const [count, bytes, minute] = values as number[];
  return { count: count!, bytes: bytes!, minute: minute! };
}
function finishShape(value: unknown): value is { released: boolean; closed: boolean } {
  return !!value && typeof value === 'object' && 'released' in value && 'closed' in value
    && typeof value.released === 'boolean' && typeof value.closed === 'boolean';
}

/** The database intent spans the Storage request. Unknown outcomes deliberately keep it open. */
export async function uploadWithIntent(input: {
  client: UploadClient; profileId: string; mime: string; body: Uint8Array; uploadId?: string; timeoutMs?: number;
}): Promise<Outcome> {
  const uploadId = input.uploadId ?? randomUUID();
  const timeoutMs = input.timeoutMs ?? 10_000;
  const ext = EXTENSIONS[input.mime];
  if (!UUID.test(input.profileId) || !UUID.test(uploadId) || !ext || input.body.byteLength < 1 || input.body.byteLength > 5 * 1024 * 1024
    || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10_000) {
    return { status: 400, error: '附件参数无效' };
  }
  const pending: Outcome = { status: 503, error: '附件上传状态待核对，请勿重复上传' };
  const bounded = async <T>(operation: () => PromiseLike<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([Promise.resolve().then(operation), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('UPLOAD_PENDING')), timeoutMs);
      })]);
    } finally { if (timer) clearTimeout(timer); }
  };
  const args = { p_profile_id: input.profileId, p_upload_id: uploadId };
  const basename = `${uploadId}.${ext}`;
  const path = `${input.profileId}/${basename}`;
  try {
    const bucket = storageFor(input.client).from('ticket-attachments') as UploadBucket;
    // Nothing is admitted yet, so a failed listing is a plain "try again", not an upload of unknown state.
    const stored = await bounded(() => storedRecently(bucket, input.profileId, Date.now())).catch(() => null);
    if (!stored) return { status: 503, error: '附件暂时无法上传，请稍后重试' };
    const begun = await bounded(() => input.client.rpc('ticket_upload_admit', { ...args, p_bytes: input.body.byteLength, ...stored }));
    const limit = limitOf(begun.error);
    if (limit) return { status: 429, error: LIMITS[limit] };
    if (begun.error || !begun.data || typeof begun.data !== 'object' || !('admitted' in begun.data)
      || begun.data.admitted !== true) return pending;
    // The listing above was read before the admission's lock: an upload of this account that finished in between is in
    // neither. Listing again now, with the other admissions in flight at admission, counts every earlier upload once at
    // least (ticket_upload_admit, STORAGE-R2). Over a limit: nothing was stored, so this admission is released as absent.
    const others = othersOf(begun.data);
    const now = Date.now();
    const recount = others && await bounded(() => storedRecently(bucket, input.profileId, now)).catch(() => null);
    const over = !others || !recount ? 'UNAVAILABLE' : recount.p_stored_minute + others.minute >= 10 ? 'UPLOAD_RATE_LIMITED'
      : recount.p_stored_count + others.count >= 20 ? 'UPLOAD_DAILY_COUNT'
        : recount.p_stored_bytes + others.bytes + input.body.byteLength > 50 * 1024 * 1024 ? 'UPLOAD_DAILY_BYTES' : null;
    if (over) {
      const released = await bounded(() => input.client.rpc('ticket_upload_finish', { ...args, p_absent: true }));
      if (released.error || !finishShape(released.data) || !released.data.released) return pending;
      return over === 'UNAVAILABLE' ? { status: 503, error: '附件暂时无法上传，请稍后重试' } : { status: 429, error: LIMITS[over] };
    }
    const uploaded = await bounded(() => bucket.upload(path, input.body, { contentType: input.mime, upsert: false }));
    // A rejected/timed-out request could still store bytes later. Do not release, delete, recreate the bucket or resend.
    if (uploaded.error || uploaded.data?.path !== path) return pending;
    const finished = await bounded(() => input.client.rpc('ticket_upload_finish', { ...args, p_absent: false }));
    if (finished.error || !finishShape(finished.data)) return pending;
    if (finished.data.released && !finished.data.closed) return { status: 200, path };
    if (!finished.data.closed || finished.data.released) return pending;
    // The original upload has definitively finished; deletion uncertainty can now be resolved by a readback.
    try { await bounded(() => bucket.remove([path])); } catch { /* No retry: read actual object state below. */ }
    // Only a successful exact-name listing proves absence here (an error is never read as "absent").
    const listed = await bounded(() => bucket.list(input.profileId, { search: basename, limit: 2 }));
    if (listed.error || !Array.isArray(listed.data) || listed.data.length !== 0) return pending;
    const released = await bounded(() => input.client.rpc('ticket_upload_finish', { ...args, p_absent: true }));
    if (released.error || !finishShape(released.data) || !released.data.released || !released.data.closed) return pending;
    return { status: 403, error: '账号已关闭，附件已清除' };
  } catch { return pending; }
}
