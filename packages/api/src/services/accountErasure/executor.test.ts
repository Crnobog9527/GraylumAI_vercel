/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ create: vi.fn(), run: vi.fn(), idle: vi.fn(), drain: vi.fn(), dispatched: vi.fn(), library: vi.fn() }));
vi.mock('./host', () => ({ createAccountErasureHost: mocks.create }));
vi.mock('./authAdapter', () => ({ createErasureAuthAdapter: vi.fn() }));
vi.mock('./storageTransport', () => ({ createErasureStorageTransport: vi.fn() }));
vi.mock('../library/erasure', () => ({ createLibraryErasureAdapter: () => ({ cleanSubject: mocks.library }) }));
import { runAccountErasureExecutor } from './executor';
const actor = '00000000-0000-4000-8000-000000000001';
const request = '00000000-0000-4000-8000-000000000002';
function client() {
  let selected = false;
  const rpc = vi.fn((name: string) => {
    let data: unknown = { recorded: true };
    if (name === 'account_erasure_executor_claim') {
      data = selected ? { claimed: false } : { claimed: true, profileId: actor, requestId: request };
      selected = true;
    }
    if (name === 'account_erasure_executor_pending') data = 1;
    if (name === 'data_use_consent_expire') data = 0;
    if (name === 'erasure_manifest_pending') data = [];
    if (name === 'erasure_manifest_cleanup') data = 0;
    if (name === 'log_retention_cleanup') data = { applicationLogs: 0, diagnosticResults: 2, scheduledJobRuns: 1, more: false };
    const promise = Promise.resolve({ data, error: null });
    return Object.assign(promise, { abortSignal: () => promise });
  });
  const observed = vi.fn().mockResolvedValue({ data: [], count: 0, error: null });
  const query = { select: vi.fn(), eq: vi.fn(), limit: vi.fn(), abortSignal: observed };
  query.select.mockReturnValue(query); query.eq.mockReturnValue(query); query.limit.mockReturnValue(query);
  return { rpc, from: vi.fn().mockReturnValue(query), observed, query };
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.create.mockReturnValue({ run: mocks.run, isIdle: mocks.idle, waitForIdle: mocks.drain, didDispatchAuth: mocks.dispatched });
  mocks.idle.mockReturnValue(true); mocks.dispatched.mockReturnValue(false);
  mocks.drain.mockResolvedValue(false);
  mocks.run.mockResolvedValue({ stage: 'erasing', retry: true, remaining: 1, manualReview: 0,
    errorCodes: ['ERASURE_CONTENT_PENDING'] });
});
it('persists a barrier retry and uses the original request and claimed token', async () => {
  const database = client();
  const summary = await runAccountErasureExecutor(database as never);
  expect(summary).toEqual({ processed: 1, completed: 0, pending: 1, failed: 0 });
  const calls = database.rpc.mock.calls as unknown as Array<[string, Record<string, unknown>]>;
  const claim = calls.find(([name]) => name === 'account_erasure_executor_claim')![1];
  expect(calls.find(([name]) => name === 'account_erasure_executor_finish')![1]).toEqual({
    p_profile_id: actor, p_request_id: request, p_token: claim.p_token,
    p_codes: ['ERASURE_CONTENT_PENDING'], p_release: true, p_auth_not_dispatched: true,
  });
});
it('does not release a claim when underlying I/O is still in flight', async () => {
  const database = client(); mocks.idle.mockReturnValue(false);
  await runAccountErasureExecutor(database as never);
  expect(database.rpc).toHaveBeenCalledWith('account_erasure_executor_finish', expect.objectContaining({
    p_release: false, p_codes: ['ERASURE_CONTENT_PENDING', 'ERASURE_EXECUTOR_IO_PENDING'],
  }));
});
it('does not retry an ambiguous claim or expose its diagnostic', async () => {
  const database = client();
  database.rpc.mockImplementationOnce(() => {
    const promise = Promise.resolve({ data: null, error: { message: 'private database detail' } });
    return Object.assign(promise, { abortSignal: () => promise }) as never;
  });
  expect(await runAccountErasureExecutor(database as never)).toEqual({ processed: 0, completed: 0, pending: 1, failed: 1 });
  expect(mocks.create).not.toHaveBeenCalled();
  expect(database.rpc.mock.calls.filter(([name]) => name === 'account_erasure_executor_claim')).toHaveLength(1);
});
it('does not report success when recording the original claim fails', async () => {
  const database = client(); const original = database.rpc.getMockImplementation()!;
  database.rpc.mockImplementation(name => {
    if (name !== 'account_erasure_executor_finish') return original(name);
    const promise = Promise.resolve({ data: { recorded: false }, error: null });
    return Object.assign(promise, { abortSignal: () => promise });
  });
  expect((await runAccountErasureExecutor(database as never)).failed).toBe(1);
  expect(mocks.run).toHaveBeenCalledOnce();
});
it('requires both historical proof and upload quiescence from service SQL', async () => {
  const database = client(); await runAccountErasureExecutor(database as never);
  const proof = mocks.create.mock.calls[0][0].verifyRetainedHistory;
  for (const [data, code] of [[{ historyComplete: false, quiescent: true }, 'ERASURE_HISTORY_UNKNOWN'],
    [{ historyComplete: false, quiescent: false }, 'ERASURE_HISTORY_UNKNOWN'],
    [{ historyComplete: true, quiescent: false }, 'ERASURE_STORAGE_UNPROVEN']] as const) {
    database.rpc.mockImplementationOnce(() => {
      const promise = Promise.resolve({ data, error: null });
      return Object.assign(promise, { abortSignal: () => promise });
    });
    await expect(proof(actor, new AbortController().signal)).rejects.toThrow(code);
  }
});

it('releases the original claim after slow I/O actually drains within the cron budget', async () => {
  const database = client(); mocks.idle.mockReturnValue(false); mocks.drain.mockResolvedValue(true);
  await runAccountErasureExecutor(database as never);
  expect(mocks.drain).toHaveBeenCalledOnce();
  expect(database.rpc).toHaveBeenCalledWith('account_erasure_executor_finish', expect.objectContaining({ p_release: true }));
});

it('reconciles a committed claim after losing its response with the original token', async () => {
  const database = client(); const original = database.rpc.getMockImplementation()!;
  database.rpc.mockImplementationOnce(name => {
    original(name);
    const promise = Promise.resolve({ data: null, error: { message: 'synthetic lost response' } });
    return Object.assign(promise, { abortSignal: () => promise }) as never;
  });
  database.observed.mockResolvedValue({ data: [{ profile_id: actor, request_id: request }], count: 1, error: null });
  const result = await runAccountErasureExecutor(database as never);
  expect(result.failed).toBe(0); expect(mocks.run).toHaveBeenCalledOnce();
  const calls = database.rpc.mock.calls as unknown as Array<[string, Record<string, unknown>]>;
  const token = calls.find(([name]) => name === 'account_erasure_executor_claim')![1].p_token;
  expect(database.query.eq).toHaveBeenCalledWith('executor_token', token);
  expect(calls.find(([name]) => name === 'account_erasure_executor_finish')![1].p_token).toBe(token);
});

it.each([false, true])('observes an uncertain finish before retrying its original idle claim (committed=%s)', async committed => {
  const database = client(); const original = database.rpc.getMockImplementation()!; let lost = false;
  database.rpc.mockImplementation(name => {
    if (name === 'account_erasure_executor_finish' && !lost) {
      lost = true;
      const promise = Promise.resolve({ data: null, error: { message: 'synthetic uncertainty' } });
      return Object.assign(promise, { abortSignal: () => promise }) as never;
    }
    return original(name);
  });
  database.observed.mockImplementation(async () => {
    const calls = database.rpc.mock.calls as unknown as Array<[string, Record<string, unknown>]>;
    const token = calls.find(([name]) => name === 'account_erasure_executor_claim')![1].p_token;
    return { data: [{ request_id: request, executor_token: committed ? null : token }], count: 1, error: null };
  });
  expect((await runAccountErasureExecutor(database as never)).failed).toBe(0);
  expect(database.rpc.mock.calls.filter(([name]) => name === 'account_erasure_executor_finish')).toHaveLength(committed ? 1 : 2);
});

it('uses available daily budget beyond 20 subjects and resumes remaining work next invocation', async () => {
  let now = 0, remaining = 60;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  const database = client();
  database.rpc.mockImplementation(name => {
    let data: unknown = { recorded: true };
    if (name === 'account_erasure_executor_claim') data = remaining > 0
      ? { claimed: true, profileId: actor, requestId: request } : { claimed: false };
    if (name === 'account_erasure_executor_pending') data = remaining;
    if (name === 'data_use_consent_expire') data = 0;
    if (name === 'erasure_manifest_pending') data = [];
    if (name === 'erasure_manifest_cleanup') data = 0;
    if (name === 'log_retention_cleanup') data = { applicationLogs: 0, diagnosticResults: 0, scheduledJobRuns: 0, more: false };
    const promise = Promise.resolve({ data, error: null });
    return Object.assign(promise, { abortSignal: () => promise });
  });
  mocks.run.mockImplementation(async () => {
    now += 1000; remaining--;
    return { stage: 'completed', retry: false, errorCodes: [] };
  });
  try {
    expect(await runAccountErasureExecutor(database as never)).toEqual({ processed: 40, completed: 40, pending: 20, failed: 0 });
    expect(now).toBe(40_000);
    now += 24 * 60 * 60 * 1000;
    expect(await runAccountErasureExecutor(database as never)).toEqual({ processed: 20, completed: 20, pending: 0, failed: 0 });
    expect(remaining).toBe(0);
  } finally { clock.mockRestore(); }
});

it('persists the processor SQLSTATE diagnostic on the existing request and releases only idle I/O', async () => {
  const database = client();
  mocks.run.mockResolvedValue({ stage: 'erasing', retry: true, remaining: 1, manualReview: 0,
    errorCodes: ['ERASURE_RPC_SCRUB_CONTENT_21000', 'ERASURE_RPC_FAILED', 'ERASURE_RPC_UNCERTAIN'] });
  await runAccountErasureExecutor(database as never);
  expect(database.rpc).toHaveBeenCalledWith('account_erasure_executor_finish', expect.objectContaining({
    p_codes: ['ERASURE_RPC_SCRUB_CONTENT_21000', 'ERASURE_RPC_FAILED', 'ERASURE_RPC_UNCERTAIN'], p_release: true,
  }));
});

it('cleans expired Gold digests through the existing cron and reports cleanup failure', async () => {
  const database = client();
  const original = database.rpc.getMockImplementation()!;
  database.rpc.mockImplementation(name => name === 'pay_waffo_expire_gold_identities'
    ? { abortSignal: () => Promise.resolve({ data: null, error: { code: 'XX000' } }) } as never
    : original(name));
  const result = await runAccountErasureExecutor(database as never);
  expect(result.failed).toBe(1);
  expect(database.rpc).toHaveBeenCalledWith('pay_waffo_expire_gold_identities', {});
});
it('expires the D5 consent audit through the same cron and reports expiry failure', async () => {
  const database = client();
  await runAccountErasureExecutor(database as never);
  expect(database.rpc).toHaveBeenCalledWith('data_use_consent_expire', {});
  const original = database.rpc.getMockImplementation()!;
  database.rpc.mockImplementation(name => name === 'data_use_consent_expire'
    ? { abortSignal: () => Promise.resolve({ data: null, error: { code: 'XX000' } }) } as never
    : original(name));
  expect((await runAccountErasureExecutor(database as never)).failed).toBe(1);
});
it('syncs the off-database erasure manifest and its 35-day cleanup in the same cron, reporting failure', async () => {
  const database = client();
  await runAccountErasureExecutor(database as never);
  expect(database.rpc).toHaveBeenCalledWith('erasure_manifest_pending', { n: 100 });
  expect(database.rpc).toHaveBeenCalledWith('erasure_manifest_cleanup', {});
  const original = database.rpc.getMockImplementation()!;
  database.rpc.mockImplementation(name => name === 'erasure_manifest_cleanup'
    ? Promise.resolve({ data: null, error: { code: 'XX000' } }) as never : original(name));
  expect((await runAccountErasureExecutor(database as never)).failed).toBe(1);
});
it('removes expired log rows through the same cron and reports a cleanup failure', async () => {
  const database = client();
  expect((await runAccountErasureExecutor(database as never)).failed).toBe(0);
  expect(database.rpc).toHaveBeenCalledWith('log_retention_cleanup', {});
  const original = database.rpc.getMockImplementation()!;
  database.rpc.mockImplementation(name => name === 'log_retention_cleanup'
    ? { abortSignal: () => Promise.resolve({ data: null, error: { code: 'XX000' } }) } as never
    : original(name));
  expect((await runAccountErasureExecutor(database as never)).failed).toBe(1);
});
it('accepts the payment notice count added to the shared retention RPC', async () => {
  const database = client();
  const original = database.rpc.getMockImplementation()!;
  database.rpc.mockImplementation(name => {
    if (name !== 'log_retention_cleanup') return original(name);
    const promise = Promise.resolve({ data: {
      applicationLogs: 0, diagnosticResults: 0, scheduledJobRuns: 0, paymentNotices: 0, more: false,
    }, error: null });
    return Object.assign(promise, { abortSignal: () => promise }) as never;
  });
  expect((await runAccountErasureExecutor(database as never)).failed).toBe(0);
});
it('keeps draining a log backlog within ten batches and reports what is left', async () => {
  const database = client();
  const original = database.rpc.getMockImplementation()!;
  let calls = 0;
  const reply = (more: boolean) => {
    const promise = Promise.resolve({ data: { applicationLogs: 5000, diagnosticResults: 0, scheduledJobRuns: 0, more }, error: null });
    return Object.assign(promise, { abortSignal: () => promise });
  };
  database.rpc.mockImplementation(name => name === 'log_retention_cleanup' ? reply(++calls < 3) as never : original(name));
  expect((await runAccountErasureExecutor(database as never)).failed).toBe(0);
  expect(calls).toBe(3);
  calls = 0;
  database.rpc.mockImplementation(name => name === 'log_retention_cleanup' ? (calls++, reply(true)) as never : original(name));
  expect((await runAccountErasureExecutor(database as never)).failed).toBe(1);
  expect(calls).toBe(10);
});
it('stops starting log cleanup batches once the work deadline has passed', async () => {
  const database = client();
  const original = database.rpc.getMockImplementation()!;
  let calls = 0;
  database.rpc.mockImplementation(name => {
    if (name !== 'log_retention_cleanup') return original(name);
    calls++;
    const promise = Promise.resolve({ data: { applicationLogs: 5000, diagnosticResults: 0, scheduledJobRuns: 0, more: true }, error: null });
    return Object.assign(promise, { abortSignal: () => promise }) as never;
  });
  expect((await runAccountErasureExecutor(database as never, Date.now() - 1)).failed).toBe(1);
  expect(calls).toBe(1);
});

it('erases the profile avatar after the library, in the same storage pass that gates Auth deletion (PROFILE-AVATAR)', async () => {
  const database = client();
  const list = vi.fn().mockResolvedValueOnce({ data: [{ name: '00000000-0000-4000-8000-0000000000aa.webp', id: 'o1' }], error: null })
    .mockResolvedValueOnce({ data: [], error: null });
  const remove = vi.fn().mockResolvedValue({ data: [], error: null });
  // The chat photo bucket comes last and holds nothing for this account.
  const photos = { list: vi.fn().mockResolvedValue({ data: [], error: null }), remove: vi.fn() };
  const from = vi.fn((bucket: string) => bucket === 'profile-avatars' ? { list, remove } : photos);
  await runAccountErasureExecutor({ ...database, fileStorage: { from } } as never);
  const storage = mocks.create.mock.calls[0]![0].additionalStorage;
  // The library is not done yet: the avatar bucket is not touched and the pass is not complete.
  mocks.library.mockResolvedValueOnce({ complete: false, remaining: 2, manualReview: 0 });
  expect(await storage.cleanSubject(actor)).toEqual({ complete: false, remaining: 2, manualReview: 0 });
  expect(from).not.toHaveBeenCalled();
  mocks.library.mockResolvedValueOnce({ complete: true, remaining: 0, manualReview: 0 });
  expect(await storage.cleanSubject(actor)).toEqual({ complete: true, remaining: 0, manualReview: 0 });
  expect(from).toHaveBeenCalledWith('profile-avatars');
  expect(list).toHaveBeenCalledWith(actor, expect.objectContaining({ limit: 100 }));
  expect(remove).toHaveBeenCalledWith([`${actor}/00000000-0000-4000-8000-0000000000aa.webp`]);
});

it('erases the chat photos after the avatar, in the same storage pass that gates Auth deletion (Owner 2026-11-13)', async () => {
  const database = client();
  const session = '00000000-0000-4000-8000-0000000000b1';
  const photo = `${session}.7.0.00000000-0000-4000-8000-0000000000b2.jpg`;
  const empty = { list: vi.fn().mockResolvedValue({ data: [], error: null }), remove: vi.fn() };
  const photos = { list: vi.fn().mockResolvedValueOnce({ data: [{ name: photo, id: 'p1' }], error: null })
    .mockResolvedValueOnce({ data: [], error: null }), remove: vi.fn().mockResolvedValue({ data: [], error: null }) };
  const from = vi.fn((bucket: string) => bucket === 'chat-photos' ? photos : empty);
  await runAccountErasureExecutor({ ...database, fileStorage: { from } } as never);
  const storage = mocks.create.mock.calls[0]![0].additionalStorage;
  mocks.library.mockResolvedValueOnce({ complete: true, remaining: 0, manualReview: 0 });
  expect(await storage.cleanSubject(actor)).toEqual({ complete: true, remaining: 0, manualReview: 0 });
  expect(from.mock.calls.map(call => call[0])).toEqual(['profile-avatars', 'chat-photos', 'avatar-video']);
  expect(photos.remove).toHaveBeenCalledWith([`${actor}/${photo}`]);
  // A photo that could not be deleted keeps the pass incomplete, so Auth is not deleted yet.
  photos.list.mockResolvedValue({ data: [{ name: photo, id: 'p1' }], error: null });
  photos.remove.mockResolvedValue({ data: null, error: new Error('down') });
  mocks.library.mockResolvedValueOnce({ complete: true, remaining: 0, manualReview: 0 });
  expect(await storage.cleanSubject(actor)).toMatchObject({ complete: false, errorCode: 'ERASURE_CHAT_PHOTO_UNKNOWN' });
});
