/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import type { GrowthPublication, GrowthSummary } from '@repo/api/src/shared/growth';
import { deliveryRows, calendarEntries, calendar, decision, parts, watch, metricName, nextSlots, priorDecision, reviewSources, shift, type Slot } from './plan';
import { checkedWrite } from './write';
import { manuscript } from './publish';

const id = (i: number) => '50000000-0000-4000-8000-' + String(i).padStart(12, '0');
const slot = (n: number, more: Partial<Slot> = {}): Slot => ({
  id: id(n), plannedOn: '2026-12-28', title: '计划', direction: null, state: 'open',
  platforms: ['x'], revision: 1, workItemId: null, ...more,
});
const pub: GrowthPublication = {
  id: id(41), revision: 1, platform: 'x', workItemId: id(15), connectionId: null,
  jobId: id(16), source: 'job', state: 'published', publishedAt: '2026-12-27T18:00:00Z',
  contentVersionId: id(17), url: null, postId: null, simulated: true,
};
const facts: GrowthSummary = {
  contractVersion: 1, today: '2026-12-28', daysFrom: '2026-12-01', stage: null,
  goals: [], days: [], connections: [], waiting: [], lessons: [], undated: [],
  businessId: id(45), asOf: '2026-12-28T02:00:00Z', slots: [
    slot(1, { workItemId: pub.workItemId, state: 'taken' }), slot(2, { platforms: ['tiktok'] }),
    slot(3, { state: 'skipped' }), slot(4, { plannedOn: '2026-12-27' }), slot(5, { state: 'taken', workItemId: id(31) }),
    slot(6), slot(7),
  ],
  tries: [{ id: id(77), revision: 1, platform: 'x', variable: 'title', change: '试试短标题', metric: 'impressions',
    state: 'accepted', sourceDeleted: false, publicationId: id(74), targetSlotId: id(6), targetWorkItemId: null,
    lessonId: null, outcome: null, decidedAt: '2026-12-27T18:00:00Z' }],
  publications: [pub, { ...pub, id: id(42), workItemId: id(31), state: 'unknown' }],
};

it('uses Monday weeks and full calendar months without timezone drift', () => {
  expect(shift('2026-12-31', false, 1)).toBe('2027-01-01');
  expect(shift('2027-01-01', false, -1)).toBe('2026-12-01');
  const days = calendar('2024-02-29', false);
  expect(days[0]).toBe('2024-01-29');
  expect(days).toContain('2024-02-29');
  expect(days.at(-1)).toBe('2024-03-03');
  expect(calendar('2026-03-01', false)).toHaveLength(42);
  expect(calendar('2027-01-01', true)[0]).toBe('2026-12-28');
  expect(calendar('2027-01-01', true)).toHaveLength(7);
});

it('only lets a simulated success suggest a later compatible slot with no pending publication or advice', () => {
  expect(reviewSources(facts, 'all').map(row => row.pub)).toEqual([pub]);
  expect(reviewSources(facts, 'tiktok')).toEqual([]);
  expect(nextSlots(facts, pub)).toEqual([slot(7)]);
  expect(nextSlots(facts, { ...pub, simulated: false })).toEqual([]);
  expect(() => decision(facts, pub, slot(7, { revision: 2 }), id(8))).toThrow();
  expect(() => decision(facts, pub, slot(2), id(8))).toThrow();
  expect(decision(facts, pub, slot(7), id(8))).toMatchObject({
    target: { kind: 'slot', id: id(7), expectedRevision: 1, contentVersionId: null, copyVersionId: null }, requestId: id(8), decision: 'accepted', metric: 'impressions',
    basis: { watchedVideo: false, comparedPosts: 0, facts: [] }, variable: 'opening',
  });
  expect(decision(facts, pub, null, id(9))).toMatchObject({ decision: 'rejected', target: null });
});

it('never falls back to an older manuscript, another account or withdrawn text', () => {
  const script = { id: id(11), kind: 'script', version: 1, status: 'final', body: '正文', contentAvailable: true, sourceAvailable: true };
  const item = { workItemId: id(3), contentType: 'video', sourceAvailable: true, archived: false, deleted: false, content: [script] };
  const data = [{ businessId: id(1), accounts: [{ items: [item] }] }];
  expect(manuscript(data, id(1), id(3))).toEqual({ ...script, contentType: 'video' });
  expect(manuscript(data, id(2), id(3))).toBeNull();
  item.content.push({ ...script, version: 2, status: 'draft' });
  expect(manuscript(data, id(1), id(3))).toBeNull();
  item.content.push({ ...script, version: 3, sourceAvailable: false });
  expect(manuscript(data, id(1), id(3))).toBeNull();
});

it('keeps a live acceptance tied to its exact platform and publication, never to a deleted source', () => {
  const live = { ...facts.tries[0]!, publicationId: pub.id, variable: 'opening' as const };
  const inconsistent = [
    { ...live, sourceDeleted: true }, { ...live, platform: 'tiktok' as const },
    { ...live, publicationId: id(42) },
  ];
  expect(priorDecision({ ...facts, tries: inconsistent }, pub)).toBeUndefined();
  const title = { ...live, variable: 'title' as const };
  expect(priorDecision({ ...facts, tries: [title] }, pub)).toBe(title);
  const withdrawn = { ...live, state: 'withdrawn' as const };
  expect(priorDecision({ ...facts, tries: [withdrawn, live] }, pub)).toEqual(live);
  expect(priorDecision({ ...facts, tries: [withdrawn] }, pub)).toEqual(withdrawn);
  const stale = { ...facts, slots: [slot(1, { workItemId: pub.workItemId }), slot(7)] };
  expect(reviewSources(stale, 'all')).toEqual([]);
  expect(nextSlots(stale, pub)).toEqual([]);
  expect(() => decision(stale, pub, slot(7), id(9))).toThrow('PLAN_CHANGED');
});

it('places real posts by local clock, clamps off-grid hours and leaves practice and untimed platforms with their plan', () => {
  const stage = { id: id(12), startsOn: '2026-12-21', timeZone: 'Asia/Shanghai', number: 1, revision: 1, planRevision: 1 };
  const slots = [slot(1, { workItemId: pub.workItemId, state: 'taken', platforms: ['x','youtube'] })];
  const rows = (publishedAt: string, simulated = false) => calendarEntries({
    ...facts, stage, slots, publications: [{ ...pub, publishedAt, simulated }],
  }, 'all', true);
  const early = rows('2026-12-28T17:04:00Z');
  expect(early).toMatchObject([
    { date: '2026-12-28', hour: null, targets: [{ platform: 'youtube', status: '计划' }] },
    { date: '2026-12-29', hour: 8, clock: '01:04', targets: [{ platform: 'x', status: '已发布' }] },
  ]);
  expect(rows('2026-12-28T15:58:00Z')[1]).toMatchObject({ hour: 22, clock: '23:58' });
  expect(rows('2026-12-28T04:30:00Z')[1]).toMatchObject({ hour: 12, clock: '12:30' });
  expect(rows('2026-12-28T17:04:00Z', true)).toMatchObject([{ date: '2026-12-28', hour: null, clock: '' }]);
});

it('separates refusals from transport failures even when refreshing fails', async () => {
  const failure = async () => { throw Error('connection lost'); };
  expect(await checkedWrite(async () => {}, failure)).toEqual({ state: 'confirmed' });
  expect(await checkedWrite(failure, failure)).toEqual({ state: 'uncertain' });
  expect(await checkedWrite(async () => { throw Error('GROWTH_UNAVAILABLE'); }, failure)).toEqual({ state: 'uncertain' });
  const conflict = async () => { throw Error('GROWTH_VERSION_CONFLICT'); };
  expect(await checkedWrite(conflict, failure, true)).toEqual({ state: 'refused', message: '稿件有新版本，请重新预览。' });
  expect(await checkedWrite(conflict, failure)).toMatchObject({ state: 'refused' });
  expect(await checkedWrite(async () => { throw Error('GROWTH_MEMBERSHIP_REQUIRED'); }, failure)).toMatchObject({ state: 'refused' });
});

it('limits each simulated change by platform and uses Chinese metrics', () => {
  expect(parts('youtube')).toEqual(['opening','title','cover','ending']);
  expect(parts('instagram')).toEqual(['opening','cover','ending']);
  expect(parts('tiktok')).toEqual(parts('instagram'));
  expect(parts('x')).toEqual(['opening','ending']);
  expect(metricName(watch('x','opening'))).toBe('展示次数');
  expect(metricName(watch('youtube','ending'))).toBe('评论数');
  expect(decision(facts, pub, null, id(10), undefined, 'ending')).toMatchObject({ variable:'ending', metric:'comments', decision:'rejected' });
  expect(() => decision(facts, pub, null, id(10), undefined, 'title')).toThrow();
});

it('requires evidence of a scheduled simulation before removing a pending warning', () => {
  const status = (patch: Partial<GrowthPublication>) => deliveryRows({
    ...facts, publications: [{ ...pub, state: 'pending', publishedAt: null, ...patch }],
  }, facts.slots[0]!, 'all')[0]!.status;
  expect(status({ simulationScheduled: true })).toBe('模拟已排');
  expect(status({})).toBe('结果待核');
  expect(status({ simulated: false, simulationScheduled: true })).toBe('结果待核');
  expect(status({ state: 'unknown', simulationScheduled: true })).toBe('结果待核');
  const scheduled: GrowthPublication = { ...pub, state: 'pending', publishedAt: null, simulationScheduled: true };
  const campaign = { ...facts, publications: [scheduled] };
  expect(reviewSources(campaign, 'all')).toEqual([]);
  expect(() => decision(campaign, scheduled, slot(7), id(8))).toThrow('PLAN_CHANGED');
});

it('uses one latest live publication per platform, and checks its exact source before adoption', () => {
  const live = { ...pub, id: id(43), simulated: false };
  const older = { ...live, id: id(44), publishedAt: '2026-11-10T00:00:00Z' };
  const campaign = { ...facts, publications: [...facts.publications, older, live] };
  expect(reviewSources(campaign, 'x').map(r => r.pub)).toEqual([live]);
  expect(reviewSources(campaign, 'x', false).map(r => r.pub)).toEqual([pub]);
  expect(nextSlots(campaign, live)).toEqual([slot(7)]);
  expect(() => decision(campaign, older, slot(7), id(8))).toThrow('PLAN_CHANGED');
  expect(decision(campaign, older, slot(7), id(8), undefined, 'opening', older.id)).toMatchObject({
    publicationId: older.id, expectedPublicationRevision: older.revision, target: { kind: 'slot', id: slot(7).id },
  });
  expect(() => decision(campaign, live, slot(7), id(8), undefined, 'opening', older.id)).toThrow('PLAN_CHANGED');
  const stale = { ...older, revision: older.revision + 1 };
  expect(() => decision(campaign, stale, slot(7), id(8), undefined, 'opening', older.id)).toThrow('PLAN_CHANGED');
  expect(decision(campaign, live, slot(7), id(8), undefined, 'ending')).toMatchObject({
    publicationId: live.id, metric: 'comments', variable: 'ending', basis: { watchedVideo: false, facts: [] },
    target: { kind: 'slot', expectedRevision: 1 },
  });
});
