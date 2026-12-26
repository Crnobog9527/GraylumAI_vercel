/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { SAMPLE_WORKSPACE } from './sample-data';
import { fansTotal, formatChange, formatNumber, leftOut, monthRange, NO_DATA, noPosts, platformMonth, scopeMonth, unreadPlatforms } from './summary-totals';
import type { BrandSummary, PlatformPublication } from './workspace-types';

const { brands: [bakery, plants] } = SAMPLE_WORKSPACE, asOf = bakery.asOf;
const post = (platform: PlatformPublication['platform'], change: Partial<PlatformPublication> = {}): PlatformPublication =>
  ({ platform, status: 'published', publishedOn: '2026-12-05', reach: 100, likes: 1, ...change });
const brand = (works: PlatformPublication[][], platforms: BrandSummary['platforms'] = bakery.platforms): BrandSummary =>
  ({ id: 'b', name: 'b', asOf, platforms, works: works.map((publications, index) => ({ id: `w${index}`, publications })) });

describe('the month', () => {
  it.each([['2026-12-26', '12月1日–12月31日'], ['2026-02-03', '2月1日–2月28日'], ['2028-02-29', '2月1日–2月29日'], ['2026-04-01', '4月1日–4月30日']])(
    '%s covers %s', (day, label) => { expect(monthRange(day).label).toBe(label); });
  it.each(['', 'today', '2026-13-01', '2026-00-10'])('%j gives no month and counts nothing', day => {
    expect(monthRange(day)).toEqual({ prefix: '', label: '' });
    expect(scopeMonth(bakery, 'all', day).works).toBe(0);
  });
  it('leaves out the month before and the month after', () => {
    const works = brand([[post('tiktok', { publishedOn: '2026-11-30' })], [post('tiktok', { publishedOn: '2027-01-01' })], [post('tiktok')]]);
    expect(platformMonth(works, 'tiktok', asOf)).toMatchObject({ posts: 1, reach: { value: 100 } });
  });
});

describe('views and impressions', () => {
  it('are two totals, never one', () => {
    const { views, impressions } = scopeMonth(bakery, 'all', asOf);
    expect(views).toEqual({ value: 4210 + 6120 + 3568 + 3346 + 3100 + 2100, posts: 6, missing: 0 });
    expect(impressions).toEqual({ value: 420 + 220, posts: 2, missing: 0 });
  });
  it('has only the kind the platforms in view report', () => {
    expect(scopeMonth(bakery, 'x', asOf)).toMatchObject({ views: null, impressions: { value: 640 } });
    expect(scopeMonth(bakery, 'tiktok', asOf)).toMatchObject({ views: { value: 11566 }, impressions: null });
  });
});

describe('what counts', () => {
  it('counts a work on several platforms once', () => {
    expect(scopeMonth(bakery, 'all', asOf).works).toBe(3);
    expect(scopeMonth(bakery, 'x', asOf).works).toBe(2);
    expect(platformMonth(bakery, 'instagram', asOf).posts).toBe(3);
  });
  it('does not count a failed or a scheduled publication, whatever it carries', () => {
    const works = brand([[post('instagram', { status: 'failed' }), post('tiktok', { status: 'scheduled' })], [post('instagram'), post('tiktok', { status: 'failed' })]]);
    expect(scopeMonth(works, 'all', asOf)).toMatchObject({ works: 1, views: { value: 100, posts: 1 } });
    expect(platformMonth(works, 'tiktok', asOf).posts).toBe(0);
  });
  it('does not count a platform that is not connected', () => {
    expect(scopeMonth(brand([[post('youtube')]]), 'all', asOf).works).toBe(0);
  });
});

describe('missing is not zero', () => {
  it('no posts on a platform that was not read this month is "not known"; read earlier this month, it is none up to that day', () => {
    const read = (readOn: string | null) => brand([], [{ ...bakery.platforms[0], readOn }]);
    for (const day of [null, '2026-11-30']) {
      expect(unreadPlatforms(read(day), 'all', asOf)).toEqual(['instagram']);
      expect(noPosts(read(day), 'instagram', asOf)).toBe('这个月的作品暂无数据');
    }
    expect(unreadPlatforms(read('2026-12-01'), 'all', asOf)).toEqual(['instagram']);
    expect(unreadPlatforms(read(asOf), 'all', asOf)).toEqual([]);
    expect(noPosts(read('2026-12-03'), 'instagram', asOf)).toBe('截至12月3日还没发');
    expect(noPosts(read(asOf), 'instagram', asOf)).toBe('这个月还没发');
    expect(unreadPlatforms(read(null), 'tiktok', asOf)).toEqual([]);
  });
  it('a platform that gave no number', () => {
    expect(platformMonth(plants, 'youtube', asOf)).toEqual({ posts: 1, reach: { value: 1860, posts: 1, missing: 0 }, likes: { value: null, posts: 1, missing: 1 } });
    expect(formatNumber(null)).toBe(NO_DATA);
    expect(fansTotal(plants)).toEqual({ value: null, known: 0 });
  });
  it('a real zero stays zero', () => {
    expect(platformMonth(brand([[post('x', { reach: 0 })]]), 'x', asOf).reach).toEqual({ value: 0, posts: 1, missing: 0 });
    expect(formatNumber(0)).toBe('0');
    expect(formatChange(0)).toBe('0');
  });
  it('a total says how many posts it leaves out', () => {
    expect(scopeMonth(brand([[post('tiktok')], [post('tiktok', { reach: null })]]), 'all', asOf).views).toEqual({ value: 100, posts: 2, missing: 1 });
  });
  it('a card says which of its numbers leaves posts out, each on its own', () => {
    const note = (...posts: Partial<PlatformPublication>[]) => leftOut('tiktok', platformMonth(brand(posts.map(over => [post('tiktok', over)])), 'tiktok', asOf));
    expect(note({ likes: 10 }, { likes: null })).toBe('本月获赞有 1 条暂无数据，没算进去');
    expect(note({ likes: 10 }, { reach: null, likes: null }, { likes: null })).toBe('本月播放有 1 条、本月获赞有 2 条暂无数据，没算进去');
    expect(note({ likes: 10 }, { likes: 0 })).toBeNull();
    expect(note({ likes: null })).toBeNull();
  });
  it('followers are summed over the platforms that gave them', () => {
    expect(fansTotal(bakery)).toEqual({ value: 1379 + 2143 + 146, known: 3 });
    expect(fansTotal(brand([], [bakery.platforms[0], plants.platforms[0]]))).toEqual({ value: 1379, known: 1 });
  });
});

it.each<[number | null | undefined, string]>([[1379, '1,379'], [99999, '99,999'], [123456, '12.3 万'], [100000, '10 万'], [NaN, NO_DATA], [Infinity, NO_DATA],
  [undefined, NO_DATA]])('%s is written %s', (value, text) => { expect(formatNumber(value)).toBe(text); });
it.each<[number | null, string]>([[16, '+16'], [-5, '-5'], [null, NO_DATA]])('a change of %s is written %s', (value, text) => {
  expect(formatChange(value)).toBe(text);
});
