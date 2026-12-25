/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { goalProgress, platformActual, type GrowthPublication, type GrowthSummary } from './index';

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
type Facts = Parameters<typeof platformActual>[0];
const facts = (over: Partial<Facts> = {}): Facts => ({
  daysFrom: '2026-12-01', undated: [], publications: [],
  stage: { id: id(1), number: 1, startsOn: '2026-12-01', timeZone: 'America/New_York', revision: 1, planRevision: 1 },
  connections: [{ id: id(2), platform: 'tiktok', status: 'connected', lastSuccessAt: '2026-12-20T00:00:00Z' }],
  days: [day('2026-12-02', 300), day('2026-12-09', 200), day('2026-12-30', 9999)], ...over });
const day = (on: string, value: number | null, unread = 0): GrowthSummary['days'][number] =>
  ({ platform: 'tiktok', metric: 'views', on, posts: 1, unread, value });
const sent = (over: Partial<GrowthPublication> = {}): GrowthPublication => ({ id: id(3), revision: 1, workItemId: id(4), platform: 'tiktok',
  connectionId: id(2), jobId: null, source: 'manual', simulated: false, contentVersionId: null, state: 'published',
  publishedAt: '2026-12-10T15:00:00Z', url: null, postId: null, ...over });
const read = (over: Partial<Facts> = {}) => platformActual(facts(over), 'tiktok', '2026-12-01', '2026-12-28');

describe('platform actual', () => {
  it('adds the days inside the range only', () => {
    expect(read()).toEqual({ platform: 'tiktok', value: 500, complete: true });
  });
  it('tells a real zero from no data', () => {
    expect(read({ days: [] })).toMatchObject({ value: 0, complete: true });
    expect(read({ days: [], connections: [] })).toMatchObject({ value: null, complete: false });
    expect(platformActual(facts(), 'instagram', '2026-12-01', '2026-12-28')).toMatchObject({ value: null, complete: false });
  });
  it.each<[string, Partial<Facts>]>([
    ['a disconnected account', { connections: [{ id: id(2), platform: 'tiktok', status: 'reauth_required', lastSuccessAt: '2026-12-20T00:00:00Z' }] }],
    ['an account that was never read', { connections: [{ id: id(2), platform: 'tiktok', status: 'connected', lastSuccessAt: null }] }],
    ['a post without a number', { days: [day('2026-12-02', 500), day('2026-12-03', null, 1)] }],
    ['a post without a date', { undated: [{ platform: 'tiktok', posts: 1 }] }],
    ['a publication whose numbers are not found yet', { publications: [sent()] }],
    ['a publication nobody can confirm', { publications: [sent({ state: 'unknown', publishedAt: null })] }],
    ['a read that starts too late', { daysFrom: '2026-12-02' }],
  ])('is not complete with %s, so a goal below target stays undecided', (_name, over) => {
    const actual = read(over);
    expect(actual).toMatchObject({ complete: false });
    expect(goalProgress([{ platform: 'tiktok', weeks: [200, 200, 200, 200] }], [actual]).state).toBe('unknown');
  });
  it('is not held up by failed, waiting, pretend or later publications', () => {
    expect(read({ publications: [sent({ state: 'failed' }), sent({ state: 'pending' }), sent({ simulated: true }),
      sent({ publishedAt: '2026-12-29T15:00:00Z' }), sent({ postId: id(9) })] }).complete).toBe(true);
  });
});
