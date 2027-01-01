/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// POSITIONING-FIX 2026-12-07: a youtube.com/@name link is fetched through one extra billed lookup of its channel id.
import { describe, expect, it, vi } from 'vitest';
import type { ToolCallPolicy } from '../../turn/provider/toolBilling';
import { preparedResearch, turnResearchStore, type PreparedResearch } from '../../turn/tools/benchmarkStore';
import { youtubeHandle, youtubeHandlesIn, profileLinksIn } from '../tools/accountLinks';
import { DISABLED_RESEARCH_TOOLS, researchToolsConfigSchema } from '../vendors/config';
import { callTikhub, tikhubRouteId } from '../vendors/tikhub';
import type { ResearchCallResult, SocialKind } from '../vendors/types';
import { benchmarkFetch } from './benchmarkFetch';
import type { CachedProfile, ProfileCachePort } from './profileCache';
import type { ToolSubcallBilling, VendorCalls } from './subcall';
import type { ResearchToolContext } from './toolContext';

const user = '44444444-4444-4444-8444-444444444444';
const session = '55555555-5555-4555-8555-555555555555';
const turn = '22222222-2222-4222-8222-222222222222';
const next = '33333333-3333-4333-8333-333333333333';
const channel = `UC${'a'.repeat(22)}`;
const now = new Date('2026-12-07T00:00:00.000Z');
const message = '对标这个 youtube.com/@Some-Name';
const args = { accounts: [{ platform: 'youtube' as const, account: 'https://youtube.com/@Some-Name' }],
  source: { kind: 'user_message' as const, messageId: null } };

function memoryCache(): ProfileCachePort {
  const rows = new Map<string, CachedProfile>();
  return {
    read: async (_platform, kind, accounts) => new Map(accounts.flatMap(account => {
      const found = rows.get(`${kind}:${account}`);
      return found ? [[account, found] as const] : [];
    })),
    write: async (_platform, kind, list) => { for (const row of list) rows.set(`${kind}:${row.account}`, row); },
  };
}

const answered = (kind: SocialKind, items: ResearchCallResult['items']): ResearchCallResult => ({ vendor: 'tikhub',
  route: tikhubRouteId('youtube', kind)!, outcome: 'ok', reason: null, httpStatus: 200, supplierMayCharge: true,
  usage: { unit: 'call', units: '1' }, items, truncated: false, fetchedAt: now.toISOString() });

function fixture(options: { cache?: ProfileCachePort; prepared?: PreparedResearch; executionId?: string; lookup?: Response;
  detailAuthorId?: string; withoutHandleRoute?: boolean } = {}) {
  const kinds: SocialKind[] = options.withoutHandleRoute ? ['account_posts', 'post_detail'] : ['channel_id', 'account_posts', 'post_detail'];
  const vendor = { enabled: true, hardCapAttested: { by: user, at: now.toISOString() } };
  const config = researchToolsConfigSchema.parse({ ...DISABLED_RESEARCH_TOOLS, enabled: true,
    vendors: { tikhub: vendor, parallel: vendor, firecrawl: vendor }, verifiedPlatforms: ['youtube'], benchmarkPlatforms: ['youtube'],
    routes: kinds.map(kind => ({ platform: 'youtube', kind, vendor: 'tikhub', route: tikhubRouteId('youtube', kind),
      backup: null, maxUnitsPerCall: '1' })) });
  const policies: ToolCallPolicy[] = kinds.map(kind => ({ provider: 'tikhub', account: 'tikhub-main',
    model: `tikhub:${tikhubRouteId('youtube', kind)}`, protocol: 'research-tool-v1', modelId: user, multiplier: '6',
    lookupSupported: false, upperUsd: '0.001', purposes: ['question'], toolPricing: { unit: 'call', currency: 'USD', price: '0.001',
      unitsPerPrice: '1', usdPerCurrency: null, entryHash: 'a'.repeat(64), validUntil: '2027-01-01T00:00:00Z', maxUnitsPerCall: '1' } }));
  const executionId = options.executionId ?? turn;
  const turnStore = turnResearchStore({ actorId: user, sessionId: session, requestId: executionId, text: message,
    prepared: options.prepared ?? preparedResearch.parse({}) });
  const record = vi.fn<ToolSubcallBilling['record']>().mockResolvedValue({ accountClosed: false, contentDeleted: false });
  const tikhub = vi.fn<VendorCalls['tikhub']>(async (call, deps) => {
    // The lookup runs the real adapter against a recorded-shape answer, so the request and the parsing are covered.
    if (call.kind === 'channel_id') return callTikhub(call, { ...deps, fetchImpl: async () => (options.lookup
      ?? new Response(JSON.stringify({ code: 200, data: { channel_id: channel, source: 'page_parse' } }))).clone() });
    if (call.kind === 'account_posts') return answered(call.kind, [{ fields: { id: 'abcdefghijk', title: '第一条' }, missing: [] }]);
    return answered(call.kind, [{ fields: { id: 'abcdefghijk', ...(options.detailAuthorId ? { authorId: options.detailAuthorId } : {}), followers: 20_000, publishedAt: now.toISOString() }, missing: [] }]);
  });
  const ctx: ResearchToolContext = { scope: { userId: user, sessionId: session }, executionId, config, store: turnStore.store,
    subcall: { policies, evidence: turnStore.store.evidence(), phase: 'question', secrets: async () => 'k', rateCounter: async () => true,
      nextSequence: () => 0, newId: () => user, vendors: { tikhub } as unknown as VendorCalls,
      billing: { runId: user, claim: async () => ({ state: 'claimed', callId: user, token: 'token' }), dispatch: async () => true, record } },
    emit: () => {}, now: () => now, profileCache: options.cache ?? memoryCache() };
  const run = async (left = 12) => JSON.parse(await benchmarkFetch(ctx, args, { left, used: 0 }));
  const sent = () => tikhub.mock.calls.map(([call]) => `${call.kind}:${call.kind === 'post_detail' ? call.postId : call.account}`);
  return { run, sent, record, turnStore, tikhub };
}

describe('a YouTube @handle link in the user\'s message', () => {
  it('is read as a handle, in the channel link forms only, and stays out of ordinary profile links', () => {
    for (const value of ['@Some-Name', 'youtube.com/@Some-Name', 'https://www.youtube.com/@some-name/videos']) {
      expect(youtubeHandle(value)).toBe('@some-name');
    }
    for (const value of ['some-name', 'https://youtube.com/watch?v=abc', 'https://youtube.com/@some-name/community/post',
      'https://evil.example/@some-name']) expect(youtubeHandle(value)).toBeNull();
    expect(youtubeHandlesIn(message)).toEqual([{ platform: 'youtube', account: '@some-name' }]);
    expect(profileLinksIn(message)).toEqual([]);
  });

  it('reads a Chinese or mixed name whole, never a shorter name that could be another channel', () => {
    const read = (text: string) => youtubeHandlesIn(text).map(item => item.account);
    expect(read('https://youtube.com/@中文频道')).toEqual(['@中文频道']);
    expect(read('看看youtube.com/@abc中文频道，还有 youtube.com/@老王的店/videos')).toEqual(['@abc中文频道', '@老王的店']);
    expect(read('youtube.com/@%E4%B8%AD%E6%96%87%E9%A2%91%E9%81%93')).toEqual(['@中文频道']);
    // Chinese that plainly starts a sentence is not part of the name.
    expect(read('youtube.com/@Some-Name这个账号和youtube.com/@other的频道')).toEqual(['@some-name', '@other']);
    expect(read('youtube.com/@中文频道这个号')).toEqual(['@中文频道']);
    expect(read('https://evil.example/r?to=a,youtube.com/@中文频道')).toEqual([]);
    // Raw and percent-encoded characters in one name: all of it or nothing, never the part before the "%".
    expect(read('youtube.com/@abc中文%E9%A2%91%E9%81%93')).toEqual(['@abc中文频道']);
    expect(read('youtube.com/@%E4%B8%AD文%E9%A2%91道')).toEqual(['@中文频道']);
    expect(read('youtube.com/@abc中文%zz')).toEqual([]);
    // A post or sub-page link is not the channel's own, whatever the name is written in.
    for (const link of ['youtube.com/@abc中文/community/post', 'https://youtube.com/@中文频道/community', 'youtube.com/@some-name/community/post']) {
      expect(read(link)).toEqual([]);
    }
    expect(read('youtube.com/@abc中文/videos?si=1，谢谢')).toEqual(['@abc中文']);
  });

  it('looks the channel id up once and fetches that channel', async () => {
    const f = fixture();
    const result = await f.run();
    expect(f.sent()).toEqual(['channel_id:@some-name', `account_posts:${channel}`, 'post_detail:abcdefghijk']);
    expect(result.items[0].fields).toMatchObject({ platform: 'youtube', account: channel });
    expect(f.turnStore.journal()?.fetches).toEqual([expect.objectContaining({ account: channel, state: 'succeeded', pasted: true })]);
  });

  it.each([[channel, 20_000], [`UC${'b'.repeat(22)}`, null]] as const)(
    'uses only the requested channel’s detail for subscribers and recency (author %s)', async (detailAuthorId, expected) => {
      const f = fixture({ detailAuthorId });
      const result = await f.run();
      const { metrics } = JSON.parse(result.items[0].fields.evidence);
      expect(metrics.followers.value).toBe(expected);
      expect(metrics.lastPublishedAt.value).toBe(expected === null ? null : now.toISOString());
      if (expected === null) expect(metrics.followers.refs).toEqual([]);
      expect(f.sent()).toHaveLength(3);
    });

  it('sent again, costs nothing: the id is cached and the account\'s evidence is already there', async () => {
    const cache = memoryCache();
    const first = fixture({ cache });
    await first.run();
    const journal = first.turnStore.journal()!;
    const again = fixture({ cache, executionId: next,
      prepared: preparedResearch.parse({ fetches: journal.fetches }) });
    const result = await again.run();
    expect(again.sent()).toEqual([]);
    expect(again.record).not.toHaveBeenCalled();
    expect(result.items[0].fields.account).toBe(channel);
  });

  it('with the id cached, needs no allowance for the lookup, and none at all for evidence already there', async () => {
    const cache = memoryCache();
    const first = fixture({ cache });
    await first.run();
    const fresh = fixture({ cache, executionId: next });
    expect((await fresh.run(2)).items[0].fields.account).toBe(channel);
    expect(fresh.sent()).toEqual([`account_posts:${channel}`, 'post_detail:abcdefghijk']);
    const known = fixture({ cache, executionId: next, prepared: preparedResearch.parse({ fetches: first.turnStore.journal()!.fetches }) });
    expect((await known.run(0)).items[0].fields.account).toBe(channel);
    expect(known.sent()).toEqual([]);
  });

  it('the same request replayed reads its saved lookups, even with no cache', async () => {
    const first = fixture();
    await first.run();
    const journal = first.turnStore.journal()!;
    const replay = fixture({ prepared: preparedResearch.parse({ operations: journal.operations }) });
    await replay.run();
    expect(replay.sent()).toEqual([]);
  });

  it('never resends an unknown channel lookup in a later authorized turn without a cache hit', async () => {
    const first = fixture();
    first.tikhub.mockRejectedValueOnce(new Error('response lost after dispatch'));
    await first.run();
    expect(first.sent()).toEqual(['channel_id:@some-name']);
    const operations = first.turnStore.journal()!.operations;
    expect(operations).toMatchObject([{ state: 'unknown' }]);
    const replay = fixture({ executionId: next, prepared: preparedResearch.parse({ operations }) });
    const result = await replay.run();
    expect(replay.sent()).toEqual([]);
    expect(result.items[0].fields.status).toBe('lookup_unavailable');
  });

  it('a lookup the supplier refuses is not charged, and is not reported as a missing channel', async () => {
    const f = fixture({ lookup: new Response('{"detail":{"message":"bad"}}', { status: 500 }) });
    const result = await f.run();
    expect(f.sent()).toEqual(['channel_id:@some-name']);
    expect(f.record.mock.calls[0]![1]).toMatchObject({ cost: '0' });
    expect(f.turnStore.journal()?.fetches ?? []).toEqual([]);
    expect(result.items[0].fields).toMatchObject({ account: '@some-name', status: 'lookup_unavailable' });
  });

  it('a handle with no channel claims no account and says so', async () => {
    const f = fixture({ lookup: new Response(JSON.stringify({ code: 200, data: {} })) });
    const result = await f.run();
    expect(f.sent()).toEqual(['channel_id:@some-name']);
    expect(f.turnStore.journal()?.fetches ?? []).toEqual([]);
    expect(result).toMatchObject({ status: 'partial', items: [{ fields: { status: 'channel_not_found' } }] });
  });

  it('sends nothing without the lookup route, or when the round cannot afford the fetch behind it', async () => {
    const unrouted = fixture({ withoutHandleRoute: true });
    expect((await unrouted.run()).status).toBe('partial');
    expect(unrouted.sent()).toEqual([]);
    const short = fixture();
    expect((await short.run(2)).status).toBe('budget_exhausted');
    expect(short.sent()).toEqual([]);
  });
});
