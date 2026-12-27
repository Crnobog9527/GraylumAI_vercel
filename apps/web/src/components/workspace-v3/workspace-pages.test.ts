/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { backTarget, pageName, WORKSPACE_TABS } from './workspace-pages';
import { accountDisplayName, PLATFORM_IDS } from './platforms';
import type { PlatformId } from './workspace-types';

const two: PlatformId[] = ['instagram', 'tiktok'];
const base = { canGoBack: true, tab: 'works' as const, platform: 'all' as const, businessId: 'a', platforms: two };

describe('page names', () => {
  it('names the five pages, 复盘 with what it covers', () => {
    expect(WORKSPACE_TABS.map(tab => pageName(tab.id, 'all', two))).toEqual(['目标', '选题', '作品', '发布排期', '全平台复盘']);
    expect(WORKSPACE_TABS.map(tab => pageName(tab.id, 'tiktok', two, 'phone'))).toEqual(['目标', '选题', '作品', '排期', 'TikTok 复盘']);
    expect(pageName('review', 'all', ['youtube'])).toBe('YouTube 复盘');
    expect(pageName('review', 'x', PLATFORM_IDS)).toBe('X 复盘');
  });
});

describe('the back button', () => {
  it('names every page it can have come from', () => {
    const labels = WORKSPACE_TABS.flatMap(({ id }) => (['all', ...two] as const).map(platform =>
      backTarget({ ...base, origin: { businessId: 'a', tab: id, platform } })));
    expect(labels.every(target => target.to === 'history')).toBe(true);
    expect([...new Set(labels.map(target => target.label))]).toEqual(['返回目标', '返回选题', '返回上一页', '返回作品', '返回发布排期',
      '返回全平台复盘', '返回Instagram 复盘', '返回TikTok 复盘']);
  });
  it('avoids naming the active page when going back inside it', () => {
    const origin = { businessId: 'a', tab: 'review', platform: 'tiktok' };
    const review = { ...base, origin, tab: 'review' as const };
    expect(backTarget(review).label).toBe('返回TikTok 复盘');
    expect(backTarget({ ...review, platform: 'tiktok' }).label).toBe('返回上一页');
    expect(backTarget({ ...review, platforms: ['tiktok'] }).label).toBe('返回上一页');
  });
  it('says 返回上一页 for an origin it cannot name, and never undefined, null or NaN', () => {
    const odd: unknown[] = [{}, [], { businessId: 'a' }, { businessId: 'a', tab: 'nowhere' }, { businessId: 'a', tab: null, platform: NaN },
      { businessId: 'other', tab: 'goals', platform: 'all' }, { tab: 'goals' }];
    for (const origin of odd) expect(backTarget({ ...base, origin })).toEqual({ label: '返回上一页', to: 'history' });
    for (const origin of [undefined, null, 'goals', 3, NaN]) {
      expect(backTarget({ ...base, origin })).toEqual({ label: '返回上一页', to: 'history' });
      expect(backTarget({ ...base, origin, canGoBack: false })).toEqual({ label: '返回目标', to: 'goals' });
      expect(backTarget({ ...base, origin, canGoBack: false, tab: 'goals' })).toEqual({ label: '返回首页', to: 'home' });
    }
    // A platform this brand does not have is read as all platforms.
    expect(backTarget({ ...base, origin: { businessId: 'a', tab: 'review', platform: 'x' } }).label).toBe('返回全平台复盘');
    expect(backTarget({ ...base, origin: { businessId: 'a', tab: 'review' } }).label).toBe('返回全平台复盘');
  });
});

it('replaces generated names without hiding ordinary handles', () => {
  expect(accountDisplayName('youtube-41a19c2c', '陶艺')).toBe('陶艺');
  expect(accountDisplayName('@x-001122ff', '')).toBe('');
  expect(accountDisplayName('youtube-pottery', '陶艺')).toBe('youtube-pottery');
});
