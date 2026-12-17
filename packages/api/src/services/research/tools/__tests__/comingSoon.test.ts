/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Owner 2026-12-11 "小红书上线先不开": with the shared switch as committed, no research path calls TikHub for Xiaohongshu or
// charges for it, while Douyin is unchanged.
import { describe, expect, it, vi } from 'vitest';
import { PLATFORM_COMING_SOON, XIAOHONGSHU_AVAILABLE, platformComingSoon } from '../../../../shared/platformAvailability';
import { comingSoonResult } from '../comingSoon';
import { selectRoute, type ResearchToolsConfig } from '../../vendors/config';
import { buildTikhubRequest, callTikhub, tikhubRouteId } from '../../vendors/tikhub';
import { FIXED_NOW, jsonFetch, type RecordedCall } from '../../vendors/__tests__/fetchDoubles';
import { researchTools } from '../../../turn/tools/research';
import { freeSlots, ledger, policy, result } from '../../../turn/tools/__tests__/fixtures';

const route = (platform: 'xiaohongshu' | 'douyin', kind: 'keyword_posts' | 'account_profile' | 'account_posts') =>
  ({ platform, kind, vendor: 'tikhub' as const, route: tikhubRouteId(platform, kind)!, backup: null, maxUnitsPerCall: '1' as const });
const config: ResearchToolsConfig = {
  version: 1, enabled: true,
  vendors: { tikhub: { enabled: true, hardCapAttested: null }, parallel: { enabled: false, hardCapAttested: null },
    firecrawl: { enabled: false, hardCapAttested: null } },
  // A stored config that still lists Xiaohongshu stays valid; the switch alone keeps it closed.
  verifiedPlatforms: ['xiaohongshu', 'douyin'], benchmarkPlatforms: ['xiaohongshu', 'douyin'],
  routes: [route('xiaohongshu', 'keyword_posts'), route('xiaohongshu', 'account_profile'), route('xiaohongshu', 'account_posts'),
    route('douyin', 'keyword_posts'), route('douyin', 'account_profile'), route('douyin', 'account_posts')],
  limits: { maxSubcallsPerRound: 12, discoverSubcalls: 4 },
  recentGrowth: { maxFirstPostAgeDays: 30, minViewsToFollowers: '1' },
};
const parse = (text: string) => JSON.parse(text) as { status: string; reason: string | null; message?: string; nextStep?: string };

describe('Xiaohongshu is listed but closed (Owner 2026-12-11)', () => {
  it('is one switch, off as committed, and only for Xiaohongshu', () => {
    expect(XIAOHONGSHU_AVAILABLE).toBe(false);
    expect(platformComingSoon('xiaohongshu')).toBe(true);
    for (const platform of ['douyin', 'tiktok', 'youtube', 'x']) expect(platformComingSoon(platform)).toBe(false);
  });

  it('a tool naming Xiaohongshu gets a free "coming soon" answer the model can pass on; other platforms get none', () => {
    for (const args of [{ platform: 'xiaohongshu', keywords: ['露营'] }, { keywordConfirmationId: 'x', platforms: ['douyin', 'xiaohongshu'] },
      { accounts: [{ platform: 'xiaohongshu', account: '61b46d790000000010008153' }], source: { kind: 'user_message' } }]) {
      const out = parse(comingSoonResult(args)!);
      expect(out).toMatchObject({ status: 'not_supported', reason: PLATFORM_COMING_SOON });
      expect(out.message).toContain('小红书对标即将支持');
      for (const line of [out.message, out.nextStep]) {
        expect(line).toContain('没收查询费');
        expect(line).not.toContain('没有扣积分');
      }
      expect(out.nextStep).toContain('抖音');
    }
    expect(comingSoonResult({ platform: 'douyin', keywords: ['露营'] })).toBeNull();
    expect(comingSoonResult({ keywordConfirmationId: 'x', platforms: ['douyin', 'tiktok'] })).toBeNull();
    expect(comingSoonResult({ discoveryId: 'x' })).toBeNull();
  });

  it('is never routed, whatever the stored config lists; Douyin still is', () => {
    expect(selectRoute(config, 'xiaohongshu', 'keyword_posts')).toEqual({ ok: false, reason: PLATFORM_COMING_SOON });
    expect(selectRoute(config, 'xiaohongshu', 'account_profile', 'benchmark')).toEqual({ ok: false, reason: PLATFORM_COMING_SOON });
    expect(selectRoute(config, 'douyin', 'keyword_posts')).toMatchObject({ ok: true, vendor: 'tikhub' });
    expect(selectRoute(config, 'douyin', 'account_posts', 'benchmark')).toMatchObject({ ok: true, vendor: 'tikhub' });
  });

  it('the TikHub adapter itself sends nothing for Xiaohongshu and reports no charge; Douyin is sent as before', async () => {
    const calls: RecordedCall[] = [];
    const deps = { apiKey: 'test-key', fetchImpl: jsonFetch(200, { code: 200, data: {} }, calls), now: FIXED_NOW, timeoutMs: 50 };
    expect(buildTikhubRequest({ platform: 'xiaohongshu', kind: 'keyword_posts', keyword: '露营' })).toEqual({ reason: PLATFORM_COMING_SOON });
    const xhs = await callTikhub({ platform: 'xiaohongshu', kind: 'account_profile', account: '61b46d790000000010008153' }, deps);
    expect(xhs).toMatchObject({ outcome: 'not_sent', reason: PLATFORM_COMING_SOON, supplierMayCharge: false, usage: { units: '0' } });
    expect(calls).toHaveLength(0);
    await callTikhub({ platform: 'douyin', kind: 'keyword_posts', keyword: '露营' }, deps);
    expect(calls).toHaveLength(1);
  });

  it('a chat lookup on Xiaohongshu calls no supplier and opens no billed row; the same lookup on Douyin does', async () => {
    const tikhub = vi.fn(async () => result({ vendor: 'tikhub', route: tikhubRouteId('douyin', 'keyword_posts')! }));
    const h = ledger();
    const tools = researchTools({ calls: h.deps, config, names: ['social_search'], offered: ['social_search'], maxCalls: 3, maxSubcalls: 12,
      suppliers: { keys: { tikhub: 'K' }, slots: freeSlots, vendors: { tikhub, parallel: vi.fn(), firecrawl: vi.fn() },
        policies: [policy('tikhub', tikhubRouteId('douyin', 'keyword_posts')!)] },
      accounts: { benchmark: [], currentMessage: '' } });
    const search = tools.find(tool => tool.name === 'social_search')!;
    const xhs = parse(await search.execute({ platform: 'xiaohongshu', keywords: ['露营'], limit: null }, 'c1'));
    expect(xhs).toMatchObject({ status: 'not_supported', reason: PLATFORM_COMING_SOON });
    expect(tikhub).not.toHaveBeenCalled();
    expect(h.kinds()).toEqual([]);
    const douyin = parse(await search.execute({ platform: 'douyin', keywords: ['露营'], limit: null }, 'c2'));
    expect(douyin.status).toBe('ok');
    expect(tikhub).toHaveBeenCalledTimes(1);
    expect(h.kinds()).toEqual(['begin', 'record:ok']);
  });
});
