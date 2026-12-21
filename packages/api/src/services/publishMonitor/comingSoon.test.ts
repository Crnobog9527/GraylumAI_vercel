/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Owner 2026-12-11 "小红书上线先不开": no Xiaohongshu account is added or connected, and the daily read and the
// "读取最新帖子" button never read (or charge for) one; Douyin is unchanged.
import { describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('./billedRead', () => ({ billedTikhubRead: mocks.read, settleLeftOpenRun: vi.fn() }));
import { TRPCError } from '@trpc/server';
import { addBrandAccount } from './accounts';
import { addBenchmark, connectOwnTikhub } from './tikhub';
import { readTikhubClaim } from './tikhubRefresh';
import { guarded } from '../../routers/publishMonitorGuard';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const XHS = 'https://www.xiaohongshu.com/user/profile/61b46d790000000010008153';
const DOUYIN = 'https://www.douyin.com/user/MS4wLjABAAAAabcdefghijklmnopqrstuvwx';
const code = (promise: Promise<unknown>) => promise.then(() => 'OK', (error: { code?: string }) => error.code);

describe('Xiaohongshu accounts are refused while it is closed', () => {
  it('adding a Xiaohongshu brand account never reaches the database; Douyin does', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { accountProjectId: id(1), businessId: id(2), platform: 'douyin', account: 'a',
      created: true }, error: null });
    expect(await code(addBrandAccount({ rpc } as never, id(9), { businessId: id(2), platform: 'xiaohongshu', account: 'a' })))
      .toBe('PUBLISH_MONITOR_PLATFORM_COMING_SOON');
    expect(rpc).not.toHaveBeenCalled();
    await addBrandAccount({ rpc } as never, id(9), { businessId: id(2), platform: 'douyin', account: 'a' });
    expect(rpc).toHaveBeenCalledWith('publish_monitor_account_add', expect.objectContaining({ p_platform: 'douyin' }));
  });

  it('the API answers a clear bad request, not a server error', async () => {
    const ctx = { hasSupabaseAdminPrivileges: true, supabaseAdmin: {} as never };
    const refused = await guarded(ctx, () => addBrandAccount({ rpc: vi.fn() } as never, id(9),
      { businessId: id(2), platform: 'xiaohongshu', account: 'a' }), false).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(TRPCError);
    expect(refused).toMatchObject({ code: 'BAD_REQUEST', message: 'PUBLISH_MONITOR_PLATFORM_COMING_SOON' });
  });

  it('a Xiaohongshu profile link is neither connected nor added as a benchmark; Douyin connects', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { connectionId: id(3), platform: 'douyin' }, error: null });
    expect(await code(connectOwnTikhub({ rpc } as never, id(9), { accountProjectId: id(1), profileLink: XHS, autoTrack: true })))
      .toBe('PUBLISH_MONITOR_PLATFORM_COMING_SOON');
    expect(await code(addBenchmark({ rpc, from: vi.fn() } as never, id(9), { businessId: id(2), profileLink: XHS })))
      .toBe('PUBLISH_MONITOR_PLATFORM_COMING_SOON');
    expect(rpc).not.toHaveBeenCalled();
    await connectOwnTikhub({ rpc } as never, id(9), { accountProjectId: id(1), profileLink: DOUYIN, autoTrack: true });
    expect(rpc).toHaveBeenCalledWith('publish_monitor_tikhub_connect', expect.objectContaining({ p_platform: 'douyin' }));
  });
});

describe('a Xiaohongshu connection stored earlier is not read while it is closed', () => {
  const claim = (platform: string, account: string) => ({ connectionId: id(1), actorId: id(9), businessId: id(2), role: 'own' as const,
    lease: id(3), refreshId: id(4), platform, account, knownPosts: 0 });

  it('skips today without a TikHub call or a charge, and gives the manual button its hour back', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: true, error: null });
    const undo = vi.fn().mockResolvedValue(true);
    const out = await readTikhubClaim({ rpc } as never, {}, claim('xiaohongshu', '61b46d790000000010008153'), undo);
    expect(out).toEqual({ outcome: 'failed', fetched: false });
    expect(mocks.read).not.toHaveBeenCalled();
    expect(undo).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('publish_monitor_refresh_finish', expect.objectContaining({ p_outcome: 'failed',
      p_error: 'PLATFORM_COMING_SOON' }));
  });

  it('a Douyin connection is read as before', async () => {
    mocks.read.mockResolvedValue({ kind: 'unavailable', reason: 'x' });
    const rpc = vi.fn().mockResolvedValue({ data: true, error: null });
    await readTikhubClaim({ rpc } as never, {}, claim('douyin', 'MS4wLjABAAAAabcdefghijklmnopqrstuvwx'));
    expect(mocks.read).toHaveBeenCalledTimes(1);
  });
});
