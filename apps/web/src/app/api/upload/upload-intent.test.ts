/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import { uploadWithIntent, type UploadClient } from './upload-intent';

const actor = '00000000-0000-4000-8000-000000000001';
const uploadId = '00000000-0000-4000-8000-000000000002';
const path = `${actor}/${uploadId}.png`;
function setup(closed = false) {
  const events: string[] = [];
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    events.push(name + (args.p_absent ? ':absent' : ''));
    return { data: name === 'ticket_upload_admit' ? { admitted: true, others: { count: 0, bytes: 0, minute: 0 } }
      : { released: !closed || args.p_absent === true, closed }, error: null };
  });
  const bucket = {
    upload: vi.fn(async () => { events.push('upload'); return { data: { path }, error: null }; }),
    remove: vi.fn(async () => { events.push('remove'); return { data: [], error: null }; }),
    list: vi.fn(async (_prefix: string, options: { search?: string }) => { events.push(options.search ? 'list' : 'usage');
      return { data: [] as Array<{ name: string; created_at?: string; metadata?: { size: number } }>, error: null }; }),
  };
  const client = { rpc, fileStorage: { from: vi.fn(() => bucket) } } as unknown as UploadClient;
  return { rpc, bucket, client, events, input: { client, profileId: actor, uploadId, mime: 'image/png', body: new Uint8Array([1]) } };
}
describe('ticket upload intent', () => {
  it('admits before Storage and releases only after successful same-path upload', async () => {
    const f = setup(); expect(await uploadWithIntent(f.input)).toEqual({ status: 200, path });
    expect(f.events).toEqual(['usage', 'ticket_upload_admit', 'usage', 'upload', 'ticket_upload_finish']);
    expect(f.bucket.upload).toHaveBeenCalledExactlyOnceWith(path, f.input.body, { contentType: 'image/png', upsert: false });
    expect(f.rpc).toHaveBeenLastCalledWith('ticket_upload_finish', { p_profile_id: actor, p_upload_id: uploadId, p_absent: false });
    expect(f.bucket.remove).not.toHaveBeenCalled();
  });
  it('cleans a completed upload racing account closure before releasing its original intent', async () => {
    const f = setup(true); expect((await uploadWithIntent(f.input)).status).toBe(403);
    expect(f.events).toEqual(['usage', 'ticket_upload_admit', 'usage', 'upload', 'ticket_upload_finish', 'remove', 'list', 'ticket_upload_finish:absent']);
    expect(f.bucket.remove).toHaveBeenCalledExactlyOnceWith([path]);
    expect(f.bucket.list).toHaveBeenLastCalledWith(actor, { search: `${uploadId}.png`, limit: 2 });
  });
  it('declares the byte size at admission', async () => {
    const f = setup(); await uploadWithIntent(f.input);
    expect(f.rpc).toHaveBeenNthCalledWith(1, 'ticket_upload_admit', { p_profile_id: actor, p_upload_id: uploadId, p_bytes: 1,
      p_stored_count: 0, p_stored_bytes: 0, p_stored_minute: 0 });
  });
  it('counts the account\'s attachments stored in the last day (and minute) from R2 into the admission', async () => {
    const f = setup();
    const now = Date.now(), ago = (ms: number) => new Date(now - ms).toISOString();
    f.bucket.list.mockResolvedValueOnce({ data: [
      { name: 'a.png', created_at: ago(10_000), metadata: { size: 100 } },
      { name: 'b.png', created_at: ago(3_600_000), metadata: { size: 200 } },
      { name: 'c.png', created_at: ago(25 * 3_600_000), metadata: { size: 400 } },
    ], error: null });
    await uploadWithIntent(f.input);
    expect(f.bucket.list).toHaveBeenNthCalledWith(1, actor, { limit: 10_000 });
    expect(f.rpc).toHaveBeenNthCalledWith(1, 'ticket_upload_admit', expect.objectContaining({
      p_stored_count: 2, p_stored_bytes: 300, p_stored_minute: 1 }));
  });
  it('a failed or unreadable listing admits nothing and says try again', async () => {
    for (const listed of [{ data: null, error: new Error('down') }, { data: [{ name: 'a.png' }], error: null }]) {
      const f = setup(); f.bucket.list.mockResolvedValueOnce(listed as never);
      expect(await uploadWithIntent(f.input)).toEqual({ status: 503, error: '附件暂时无法上传，请稍后重试' });
      expect(f.rpc).not.toHaveBeenCalled(); expect(f.bucket.upload).not.toHaveBeenCalled();
    }
  });
  it('lists again after admission: an upload that finished in between counts, and over a limit nothing is stored', async () => {
    const f = setup();
    const at = new Date(Date.now() - 3_600_000).toISOString();
    const row = (n: number) => ({ name: `${n}.png`, created_at: at, metadata: { size: 1 } });
    // 18 stored when first listed; another upload of this account finishes before the admission (no intent left), then 19.
    f.bucket.list.mockResolvedValueOnce({ data: Array.from({ length: 18 }, (_, n) => row(n)), error: null })
      .mockResolvedValueOnce({ data: Array.from({ length: 19 }, (_, n) => row(n)), error: null });
    f.rpc.mockImplementationOnce(async (name: string) => { f.events.push(name);
      return { data: { admitted: true, others: { count: 1, bytes: 1, minute: 0 } }, error: null }; });
    expect(await uploadWithIntent(f.input)).toEqual({ status: 429, error: '24 小时内最多上传 20 个附件，请明天再试' });
    expect(f.bucket.upload).not.toHaveBeenCalled();
    expect(f.rpc).toHaveBeenLastCalledWith('ticket_upload_finish', { p_profile_id: actor, p_upload_id: uploadId, p_absent: true });
  });
  it.each([
    [{ count: 0, bytes: 50 * 1024 * 1024, minute: 0 }, '50MB'], [{ count: 0, bytes: 0, minute: 10 }, '一分钟'],
  ])('the recount also holds the byte and minute limits: %j', async (others, text) => {
    const f = setup();
    f.rpc.mockImplementationOnce(async () => ({ data: { admitted: true, others }, error: null }));
    const result = await uploadWithIntent(f.input);
    expect(result.status).toBe(429); expect(JSON.stringify(result)).toContain(text);
    expect(f.bucket.upload).not.toHaveBeenCalled();
  });
  it('an admission answer without the others in flight, or a failed recount, releases it and says try again', async () => {
    for (const fail of ['shape', 'list']) {
      const f = setup();
      if (fail === 'shape') f.rpc.mockImplementationOnce(async () => ({ data: { admitted: true }, error: null }) as never);
      else f.bucket.list.mockResolvedValueOnce({ data: [], error: null }).mockResolvedValueOnce({ data: null, error: new Error('down') } as never);
      expect(await uploadWithIntent(f.input)).toEqual({ status: 503, error: '附件暂时无法上传，请稍后重试' });
      expect(f.bucket.upload).not.toHaveBeenCalled();
      expect(f.rpc).toHaveBeenLastCalledWith('ticket_upload_finish', expect.objectContaining({ p_absent: true }));
    }
  });
  it.each([
    ['UPLOAD_RATE_LIMITED', '一分钟'], ['UPLOAD_DAILY_COUNT', '20 个'], ['UPLOAD_DAILY_BYTES', '50MB'],
  ])('per-user limit %s is a 429 with a readable message and never uploads', async (code, text) => {
    const f = setup(); f.rpc.mockResolvedValueOnce({ data: null, error: { message: code } } as never);
    const result = await uploadWithIntent(f.input);
    expect(result.status).toBe(429); expect(JSON.stringify(result)).toContain(text);
    expect(f.bucket.upload).not.toHaveBeenCalled(); expect(f.rpc).toHaveBeenCalledTimes(1);
  });
  it.each([{ admitted: false }, {}, null])('denied or malformed begin never uploads: %j', async data => {
    const f = setup(); f.rpc.mockResolvedValueOnce({ data, error: null } as never);
    expect((await uploadWithIntent(f.input)).status).toBe(503); expect(f.bucket.upload).not.toHaveBeenCalled();
  });
  it('begin network uncertainty never uploads or finishes', async () => {
    const f = setup(); f.rpc.mockRejectedValueOnce(new Error('private network text'));
    const result = await uploadWithIntent(f.input);
    expect(result.status).toBe(503); expect(JSON.stringify(result)).not.toContain('private');
    expect(f.rpc).toHaveBeenCalledTimes(1); expect(f.bucket.upload).not.toHaveBeenCalled();
  });
  it.each(['reject', 'timeout', 'bucket_missing', 'wrong_path'])('uncertain upload retains intent without retry: %s', async failure => {
    const f = setup(true);
    if (failure === 'reject') f.bucket.upload.mockRejectedValue(new Error('network error'));
    if (failure === 'timeout') f.bucket.upload.mockImplementation(() => new Promise(() => {}));
    if (failure === 'bucket_missing') f.bucket.upload.mockResolvedValue({ data: null, error: { message: 'Bucket not found' } } as never);
    if (failure === 'wrong_path') f.bucket.upload.mockResolvedValue({ data: { path: 'other/object' }, error: null });
    expect((await uploadWithIntent({ ...f.input, timeoutMs: 2 })).status).toBe(503);
    expect(f.bucket.upload).toHaveBeenCalledOnce(); expect(f.rpc).toHaveBeenCalledTimes(1);
    expect(f.bucket.remove).not.toHaveBeenCalled(); expect(f.events).not.toContain('list');
  });
  it.each([
    { data: null, error: { status: 404 } }, { data: false, error: { status: 400 } },
    { data: [], error: { status: 401 } }, { data: [{ name: `${uploadId}.png` }], error: null },
  ])('never mistakes absence-like or error responses for successful deletion: %j', async result => {
    const f = setup(true);
    f.bucket.list.mockImplementation(async (_prefix: string, options: { search?: string }) =>
      (options.search ? result : { data: [], error: null }) as never);
    expect((await uploadWithIntent(f.input)).status).toBe(503);
    expect(f.rpc.mock.calls.some(([, args]) => args.p_absent === true)).toBe(false);
  });
  it('readbacks uncertain remove once, without resending it', async () => {
    const f = setup(true); f.bucket.remove.mockRejectedValue(new Error('timeout after deletion'));
    expect((await uploadWithIntent(f.input)).status).toBe(403); expect(f.bucket.remove).toHaveBeenCalledOnce();
    expect(f.events.filter(event => event === 'list')).toHaveLength(1);
  });
  it('ambiguous finish leaves the original intent untouched and does not delete blindly', async () => {
    const f = setup(true);
    f.rpc.mockImplementation(async name => {
      if (name === 'ticket_upload_admit') return { data: { admitted: true, others: { count: 0, bytes: 0, minute: 0 } }, error: null };
      throw new Error('finish committed but disconnected');
    });
    expect((await uploadWithIntent(f.input)).status).toBe(503); expect(f.bucket.remove).not.toHaveBeenCalled();
    expect(f.rpc).toHaveBeenCalledTimes(2);
  });
  it.each([
    { profileId: '../other' }, { uploadId: '../file.png' }, { mime: 'text/html' },
    { body: new Uint8Array(5 * 1024 * 1024 + 1) }, { body: new Uint8Array(0) }, { timeoutMs: 0 },
  ])('rejects invalid parameters before all I/O', async patch => {
    const f = setup(); expect((await uploadWithIntent({ ...f.input, ...patch })).status).toBe(400);
    expect(f.rpc).not.toHaveBeenCalled(); expect(f.bucket.upload).not.toHaveBeenCalled();
  });
});
