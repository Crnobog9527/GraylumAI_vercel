/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { SAMPLE_WORKSPACE } from './sample-data';
import { viewFromCard, viewFromSearch, workspaceHref } from './workspace-url';

const { brands } = SAMPLE_WORKSPACE;
const read = (search: string) => {
  const view = viewFromSearch(search, brands);
  return view && [view.brand.id, view.tab, view.platform];
};

it('reads a full address, and writes the same one', () => {
  const href = workspaceHref({ businessId: 'sample-bakery', tab: 'review', platform: 'tiktok' });
  expect(href).toBe('/app/workspace?business=sample-bakery&tab=review&platform=tiktok');
  expect(read(new URL(href, 'https://x.test').search)).toEqual(['sample-bakery', 'review', 'tiktok']);
});

it.each([
  ['', ['sample-bakery', 'goals', 'all']],
  ['?business=nobody&tab=works', ['sample-bakery', 'works', 'all']],
  ['?business=sample-plants&tab=__proto__&platform=constructor', ['sample-plants', 'goals', 'all']],
  // A platform that exists, but not for this brand.
  ['?business=sample-plants&platform=tiktok', ['sample-plants', 'goals', 'all']],
  ['?business=sample-plants&platform=youtube', ['sample-plants', 'goals', 'youtube']],
  ['?platform=%E0%A4%A', ['sample-bakery', 'goals', 'all']],
])('falls back safely: %s', (search, expected) => {
  expect(read(search)).toEqual(expected);
});

it('has no page to show without a brand', () => {
  expect(viewFromSearch('?tab=works', [])).toBeNull();
});

describe('pressing a platform card', () => {
  it('shows only it, and all platforms when pressed again', () => {
    expect(viewFromCard({ tab: 'works', platform: 'all' }, 'tiktok')).toEqual({ tab: 'works', platform: 'tiktok' });
    expect(viewFromCard({ tab: 'works', platform: 'tiktok' }, 'tiktok')).toEqual({ tab: 'works', platform: 'all' });
    expect(viewFromCard({ tab: 'works', platform: 'tiktok' }, 'x')).toEqual({ tab: 'works', platform: 'x' });
  });
  it('enters the account when none of its pages is open, also for the platform last looked at', () => {
    expect(viewFromCard({ tab: null, platform: 'tiktok' }, 'tiktok')).toEqual({ tab: 'goals', platform: 'tiktok' });
  });
});

it('keeps valid dates only on the schedule page', () => {
  const view = { businessId: 'sample-bakery', tab: 'schedule', platform: 'tiktok' } as const;
  expect(workspaceHref({ ...view, scheduleDate: '2028-02-29' })).toBe(workspaceHref(view) + '&date=2028-02-29');
  expect(workspaceHref({ ...view, scheduleDate: '2026-02-29' })).toBe(workspaceHref(view));
  expect(workspaceHref({ ...view, scheduleDate: '2026-12-28&slot=x' })).toBe(workspaceHref(view));
  expect(workspaceHref({ ...view, tab: 'topics', scheduleDate: '2026-12-27' })).not.toContain('date=');
});
