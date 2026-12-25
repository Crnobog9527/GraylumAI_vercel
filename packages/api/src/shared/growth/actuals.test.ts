/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { goalProgress, platformActual, type GrowthSummary } from './index';

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
type Facts = Parameters<typeof platformActual>[0];
const facts = (over: Partial<Facts> = {}): Facts => ({
  today: '2026-12-31', daysFrom: '2026-12-01', undated: [], waiting: [],
  connections: [account()],
  days: [day('2026-12-02', 300), day('2026-12-09', 200), day('2026-12-30', 9999)], ...over });
const day = (on: string, value: number | null, unread = 0): GrowthSummary['days'][number] =>
  ({ platform: 'tiktok', metric: 'views', on, posts: 1, unread, value });
const account = (over: Partial<GrowthSummary['connections'][number]> = {}): GrowthSummary['connections'][number] =>
  ({ id: id(2), platform: 'tiktok', status: 'connected', lastSuccessAt: '2026-12-31T00:00:00Z', readThrough: '2026-12-30', ...over });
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
    ['a disconnected account', { connections: [account({ status: 'reauth_required' })] }],
    ['an account that was never read', { connections: [account({ lastSuccessAt: null, readThrough: null })] }],
    ['an account whose older posts are still being read', { connections: [account({ readThrough: null })] }],
    ['an account last read before the period ended', { connections: [account({ readThrough: '2026-12-27' })] }],
    ['a second connected account that was never read', { connections: [account(), account({ id: id(3), readThrough: null })] }],
    ['a post without a number', { days: [day('2026-12-02', 500), day('2026-12-03', null, 1)] }],
    ['a post without a date', { undated: [{ platform: 'tiktok', posts: 1 }] }],
    ['a publication whose numbers are not found yet', { waiting: [{ platform: 'tiktok', on: '2026-12-10', publications: 1 }] }],
    ['a publication nobody can confirm', { waiting: [{ platform: 'tiktok', on: null, publications: 1 }] }],
    ['a read that starts too late', { daysFrom: '2026-12-02' }],
  ])('is not complete with %s, so a goal below target stays undecided', (_name, over) => {
    const actual = read(over);
    expect(actual).toMatchObject({ complete: false });
    expect(goalProgress([{ platform: 'tiktok', weeks: [200, 200, 200, 200] }], [actual]).state).toBe('unknown');
  });
  it('does not ask for a read of today while the period still runs', () => {
    expect(read({ today: '2026-12-28', connections: [account({ readThrough: '2026-12-26' })] }).complete).toBe(true);
  });
  it('is not held up by another platform or by a publication outside the range', () => {
    expect(read({ waiting: [{ platform: 'tiktok', on: '2026-12-29', publications: 1 }, { platform: 'x', on: null, publications: 1 }] }).complete).toBe(true);
  });
});
