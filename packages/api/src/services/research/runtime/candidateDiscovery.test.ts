/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { beforeEach, expect, it, vi } from 'vitest';
import { preparedResearch, turnResearchStore } from '../../turn/tools/benchmarkStore';
import { normalizeTikhub } from '../vendors/tikhubShapes';
import { FIXED_NOW, jsonFetch } from '../vendors/__tests__/fetchDoubles';
import { callTikhub, tikhubRouteId } from '../vendors/tikhub';
import { runSubcall } from './subcall';
import type { ResearchToolContext } from './toolContext';
import { stableResearchId } from './toolContext';
import { candidateContext } from './candidateDiscovery';
import { displayOptions } from './candidateProfiles';

vi.mock('./subcall', async original => ({ ...await original<typeof import('./subcall')>(), runSubcall: vi.fn() }));
const send = vi.mocked(runSubcall);
const id = '11111111-1111-4111-8111-111111111111';
const account = 'UCaaaaaaaaaaaaaaaaaaaaaa';
const avatarUrl = 'https://yt3.ggpht.com/example';
const bio = '每周一次摄影课';
const fields = { id: account, avatarUrl, bio };
const option = { id: 'c0', platform: 'youtube', account, selectable: true, evidenceRef: id + '#1' };
const row = { ...option, metrics: { followers: { value: 0 } } };
const route = tikhubRouteId('youtube', 'account_posts')!;
const profileCall = { query: account, platform: 'youtube', dataKind: 'account_profile' };
const profile = { fields, missing: [] };
const op = stableResearchId(id, 'channel-profile', account);
const result = { vendor: 'tikhub' as const, route, outcome: 'ok' as const, reason: null, httpStatus: 200, supplierMayCharge: true,
  usage: { unit: 'call' as const, units: '1' }, items: [profile], truncated: false, fetchedAt: '2026-12-17T00:00:00Z' };

beforeEach(() => {
  send.mockReset().mockResolvedValue({ sent: true, operationId: op, callId: id, result });
});

function setup({ cached = false, prior = false, known = false, left = 2, attempted = 3, policy = true, configured = true } = {}) {
  const cursor = { accounts: [row], attempted };
  const turn = turnResearchStore({ actorId: id, sessionId: id, requestId: id, text: '', prepared: preparedResearch.parse({
    discoveries: [{ discoveryId: id, state: 'completed', cursor, platforms: ['youtube'], keywords: ['摄影'], keywordConfirmationId: id }],
    operations: prior ? [{ discoveryId: id, id: op, identityHash: 'a', state: 'unknown', result: null }] : [],
  }) });
  const write = vi.fn().mockResolvedValue(undefined);
  const ctx = { store: turn.store, now: () => new Date(), emit: vi.fn(),
    config: { enabled: true, benchmarkPlatforms: ['youtube'], vendors: { tikhub: { enabled: true } },
      routes: configured ? [{ platform: 'youtube', kind: 'account_posts', vendor: 'tikhub', route }] : [] },
    profileCache: { read: async () => cached ? new Map([[account, { profile }]]) : new Map(), write },
    subcall: { policies: policy ? [{ model: 'tikhub:' + route, provider: 'tikhub' }] : [] } } as unknown as ResearchToolContext;
  const budget = { left, used: 0 };
  const evidence = () => known ? [{ call: { ...profileCall, dataKind: 'keyword_posts' }, items: [{ fields: { authorId: account, avatarUrl } }] },
    { call: { ...profileCall, dataKind: 'post_detail' }, items: [{ fields: { authorId: account, bio } }] }] : [];
  const create = (followUp = false) => candidateContext(ctx, evidence, { budget, args: { discoveryId: id } }).store
    .createCard(id, { kind: 'candidates', options: [option], discoveryId: id, followUp });
  return { create, turn, budget, write };
}

it('keeps public author data only for discovery and never substitutes video descriptions or thumbnails', () => {
  const video = { video_id: 'abc', channel_id: account, publish_date: '2026-12-01', channel_follower_count: 12,
    thumbnail: avatarUrl, description: 'a movie', channel_avatar: avatarUrl, channel_description: bio + '\n微信 abc123\na@example.com' };
  const read = (raw: object, include = true) => normalizeTikhub({ data: raw }, 'youtube', 'post_detail', undefined, include)[0]!.fields;
  expect(read(video)).toMatchObject({ avatarUrl, bio });
  expect(read(video, false)).not.toHaveProperty('bio');
  expect(read({ ...video, channel_description: '' })).not.toHaveProperty('bio');
  for (const url of ['javascript:bad', 'https://yt3.ggpht.com.evil.example/x', 'https://a:b@yt3.ggpht.com/', 'http://127.0.0.1', '']) {
    expect(read({ ...video, channel_avatar: url })).not.toHaveProperty('avatarUrl');
  }
  const channel = { channel_id: account, title: '频道', avatar: [{ url: avatarUrl }], description: bio };
  expect(normalizeTikhub({ data: channel }, 'youtube', 'account_profile', account, true)[0]?.fields).toMatchObject(fields);
});

it('projects old counts only on the exact account, platform and evidence, including a real zero', () => {
  expect(displayOptions([option], [row])).toEqual([{ ...option, followers: 0 }]);
  for (const other of [{ evidenceRef: 'another' }, { platform: 'x' }, { account: 'other' }]) {
    expect(displayOptions([option], [{ ...row, ...other, bio }])).toEqual([option]);
  }
});

it.each([{ cached: true }, { known: true }])('reuses the search, detail and cache without a new charge %o', async config => {
  const { create, turn } = setup(config);
  expect((await create()).options[0]).toMatchObject({ avatarUrl, bio, followers: 0 });
  expect(send).not.toHaveBeenCalled();
  const journal = turn.journal()!;
  expect(journal.cards[0]?.payload.options).toEqual([option]);
  expect(displayOptions([option], journal.discoveries[0]?.cursor.accounts)[0]).toMatchObject({ avatarUrl, bio, followers: 0 });
});

it('charges only via the discovery subcall with stable identity and caches the answer', async () => {
  const { create, budget, write } = setup();
  expect((await create()).options[0]).toMatchObject({ avatarUrl, bio });
  expect(send).toHaveBeenCalledTimes(1);
  const [context, request] = send.mock.calls[0]!;
  expect(context.newId()).toBe(op);
  expect(request).toMatchObject({ route, call: { account, kind: 'account_posts' } });
  expect(budget).toEqual({ left: 1, used: 1 });
  expect(write).toHaveBeenCalledOnce();
  await create();
  expect(send).toHaveBeenCalledTimes(1);
});

it.each([{ prior: true }, { attempted: 80 }, { left: 0 }, { policy: false }, { configured: false }])(
  'does not dispatch with unresolved receipt, exhausted budget or absent route or pricing %o', async config => {
    expect((await setup(config).create()).options[0]).toMatchObject({ ...option, followers: 0 });
    expect(send).not.toHaveBeenCalled();
  });

it('never bills a follow-up or assigns another channel’s response', async () => {
  const { create, write } = setup();
  await create(true);
  expect(send).not.toHaveBeenCalled();
  send.mockResolvedValueOnce({ sent: true, operationId: op, callId: id, result: { ...result,
    items: [{ fields: { ...fields, id: 'wrong' }, missing: [] }] } });
  expect((await create()).options[0]).not.toHaveProperty('bio');
  expect(write).not.toHaveBeenCalled();
});

it('uses the session-scoped reader for first and follow-up cards and never sends a supplier request on reload', async () => {
  const { cardsWithProfiles } = await import('./candidateProfiles');
  const round = stableResearchId(id, id);
  const first = stableResearchId(round, 'first-card');
  const base = { minSelect: 1, maxSelect: 1, confirmationId: null, items: null };
  const list = [{ ...base, kind: 'keywords', cardId: id, confirmationId: id, items: ['摄影'], options: [{ id: 'k1', text: '摄影' }] },
    ...[first, op].map(cardId => ({ ...base, kind: 'candidates', cardId, options: [option] }))];
  const rpc = vi.fn(async (name: string) => ({ data: name === 'research_user_cards' ? list
    : { discoveryId: round, cursor: { accounts: [{ ...row, avatarUrl, bio }] } }, error: null }));
  const cards = await cardsWithProfiles({ rpc }, id, id);
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(rpc).toHaveBeenLastCalledWith('research_runtime_read', { a: id, s: id, e: null, p_kind: 'discovery', p_id: round });
  for (const c of cards.items.slice(1)) expect(c.options[0]).toMatchObject({ ...option, avatarUrl, bio, followers: 0 });
  expect(send).not.toHaveBeenCalled();
  const denied = vi.fn(async () => ({ data: null, error: { code: '42501' } }));
  await expect(cardsWithProfiles({ rpc: denied }, id, id)).rejects.toThrow();
  expect(denied).toHaveBeenCalledOnce();
});

it('persists the selectable base card when the next paid batch cannot open, without swallowing the stop', async () => {
  const { create, turn } = setup();
  send.mockRejectedValueOnce(new Error('TURN_PAUSED_FOR_CREDITS'));
  await expect(create()).rejects.toThrow('TURN_PAUSED_FOR_CREDITS');
  expect(turn.journal()?.cards[0]?.payload.options).toEqual([option]);
  expect(turn.journal()?.discoveries[0]?.state).toBe('completed');
});

it('uses the priced channel videos header only and no unrelated data counts as delivery', async () => {
  const read = (channel: object) => callTikhub({ platform: 'youtube', kind: 'account_posts', account,
    missingChannelFields: { avatar: true, bio: false } }, { apiKey: 'test', now: FIXED_NOW, timeoutMs: 50,
    fetchImpl: jsonFetch(200, { code: 200, data: { channel, videos: [
      { video_id: '123', title: 'unrelated video', description: 'video copy', view_count: 10 }] } }) });
  expect((await read({ id: account, name: 'test', avatar: avatarUrl, description: bio })).items).toEqual([profile]);
  expect((await read({ id: account, description: bio })).items).toEqual([]);
  expect((await read({ id: 'another', avatar: avatarUrl })).items).toEqual([]);
});

it.each(['videos', 'contents'])('empty %s do not deliver a missing channel description', async key => {
  const deps = { apiKey: 'test', now: FIXED_NOW, timeoutMs: 50,
    fetchImpl: jsonFetch(200, { code: 200, data: { channel: { id: account, avatar: avatarUrl }, [key]: [] } }) };
  const call = { platform: 'youtube' as const, kind: 'account_posts' as const, account };
  expect(await callTikhub({ ...call, missingChannelFields: { avatar: false, bio: true } }, deps))
    .toMatchObject({ outcome: 'failed', reason: 'EMPTY_OR_UNRECOGNIZED', items: [], supplierMayCharge: true });
  expect(await callTikhub(call, deps)).toMatchObject({ outcome: 'ok', reason: 'NO_RESULTS' });
});
