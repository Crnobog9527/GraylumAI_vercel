/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { SAMPLE_WORKSPACE } from '@/components/workspace-v3/sample-data';
import { isPreviousReview, libraryHrefForView, previousWorkspace, workspacePathFromHistory, workspaceReturn } from '@/components/workspace-v3/library-route';
import { WorkspaceReturn } from './workspace-return';

const state = vi.hoisted(() => ({ query: {} as Record<string, unknown> }));
vi.mock('@/trpc/client', () => ({ trpc: { workspaceV3: { summary: { useQuery: () => state.query } } } }));
const id = 'e09b7908-9c3d-4009-a393-cdccf4f31515';
const brand = { ...SAMPLE_WORKSPACE.brands[0]!, id };
const other = { ...SAMPLE_WORKSPACE.brands[1]!, id: '51beb01b-b308-4908-aecf-43c18d078e18' };
const slot = 'da08724d-ee4f-4ce2-9201-0a260318cbfb';
const brands = [other, brand];
const link = (url: string) => new URL(url, 'https://test.invalid').searchParams.get('returnTo')!;
const render = (target: string) => renderToStaticMarkup(<WorkspaceReturn target={target} />);
beforeEach(() => { state.query = { data: { brands }, isFetchedAfterMount: true }; });

it('returns to the resolved brand from goals without forwarding stray text', () => {
  const href = libraryHrefForView({ brand, tab: 'goals', platform: 'all' }, 'private-text');
  const target = link(href);
  expect(target).toBe('/app/workspace?business=' + id + '&tab=goals&platform=all');
  expect(render(target)).toMatch(/返回目标<\/a><h1>资料库/);
});
it('keeps the selected platform, tab and slot, and names a single platform even when all is selected', () => {
  const target = link(libraryHrefForView({ brand, tab: 'review', platform: 'tiktok' }, slot));
  expect(render(target)).toContain('返回TikTok 复盘');
  expect(workspaceReturn(target, brands)?.href).toBe('/app/workspace?business=' + id + '&tab=review&platform=tiktok&slot=' + slot);
  const all = (account: typeof brand) => render(link(libraryHrefForView({ brand: account, tab: 'review', platform: 'all' }, null)));
  expect(all(brand)).toContain('返回全平台复盘');
  expect(all(other)).toContain('返回YouTube 复盘');
  expect(render(link(libraryHrefForView(null, null)))).toContain('返回上一页');
});
it('never trusts a redirect, foreign brand, extra fields, invalid platform or cached revoked permission', () => {
  const target = link(libraryHrefForView({ brand, tab: 'review', platform: 'tiktok' }, null));
  for (const unsafe of ['//external.invalid', target + '#private', target + '&tab=topics', target + '&slot=text',
    target.replace(id, slot), target.replace(id, other.id), target.replace('tiktok', '__proto__'), target.replace('review', 'null')]) {
    expect(render(unsafe)).toContain('href="/app"');
    expect(render(unsafe)).not.toContain('href="/app/workspace');
  }
  state.query.isFetchedAfterMount = false;
  expect(render(target)).not.toContain('href=');
  state.query.isError = true;
  expect(render(target)).toContain('返回首页');
});

it('preserves the previous permitted workspace on a generic entry, even when another brand comes first', () => {
  const previous = '/app/workspace?business='+id+'&tab=review&platform=instagram';
  expect(workspaceReturn('/app/workspace',brands,previous)).toEqual({href:previous,label:'返回上一页'});
  expect(workspaceReturn('/app/workspace',[other],previous)).toBeNull();
  const explicit = '/app/workspace?business='+other.id+'&tab=goals&platform=all';
  expect(workspaceReturn(explicit,brands,previous)).toEqual({href:explicit,label:'返回目标'});
});

it('rebuilds the adjacent same-origin workspace only, dropping unrelated parameters and fragments', () => {
  const origin = 'https://test.invalid';
  const address = '/app/workspace?business='+id+'&tab=review&platform=instagram';
  expect(workspacePathFromHistory(origin+address+'&slot='+slot+'&private=ignored#fragment',origin)).toBe(address+'&slot='+slot);
  for (const unsafe of [null, '', 'not a url', 'https://outside.invalid'+address, origin+'/app',
    origin+address+'&business='+other.id, origin+address+'&tab=works', origin+address+'&slot=oops']) {
    expect(workspacePathFromHistory(unsafe, origin)).toBeNull();
  }
  expect(workspaceReturn('/app/workspace',brands,null)?.href).toBe('/app/workspace');
});

it('ignores a stale same-origin referrer without the Navigation API', () => {
  const origin = 'https://test.invalid';
  vi.stubGlobal('window', { location: { origin }, history: { length: 4 } });
  vi.stubGlobal('document', { referrer: origin+'/app/workspace?business='+other.id+'&tab=goals&platform=all' });
  try {
    expect(previousWorkspace()).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('only steps back to the exact authorized single review, never to another slot or a referrer', () => {
  const origin = 'https://test.invalid';
  const review = '/app/workspace?business=' + id + '&tab=review&platform=tiktok&slot=' + slot;
  let previous = origin + review;
  vi.stubGlobal('window', { location: { origin }, navigation: { currentEntry: { index: 1 }, entries: () => [{ url: previous }] } });
  try {
    expect(isPreviousReview(review)).toBe(true);
    expect(isPreviousReview(review.replace(slot, id))).toBe(false);
    expect(isPreviousReview(review.replace('tiktok', 'instagram'))).toBe(false);
    for (const extra of ['#fragment', '&private=ignored']) {
      previous = origin + review + extra;
      expect(isPreviousReview(review)).toBe(false);
    }
    previous = origin + review.split('&slot=')[0];
    expect(isPreviousReview(previous.slice(origin.length))).toBe(false);
    vi.stubGlobal('window', { location: { origin } });
    expect(isPreviousReview(review)).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('returns to the exact daily draft or receipt, rejecting ambiguous and invalid destinations', () => {
  const origin = 'https://test.invalid';
  const work = '/app/workspace?business='+id+'&tab=works&platform=all&slot='+slot;
  for (const detail of ['&dayView=draft', '&dayView=receipt&publicationId='+other.id]) {
    const target = work + detail;
    const params = new URL(target+'&private=ignored', origin).searchParams;
    const view = { brand, tab:'works', platform:'all' } as const;
    expect(link(libraryHrefForView(view, slot, params))).toBe(target);
    expect(link(libraryHrefForView({ ...view, brand:other }, slot, params))).not.toContain('slot=');
    expect(workspaceReturn(target, brands)?.href).toBe(target);
    expect(workspacePathFromHistory(origin+target+'&private=ignored', origin)).toBe(target);
    expect(workspaceReturn(target, [other])).toBeNull();
  }
  for (const detail of ['&dayView=invalid', '&dayView=draft&dayView=draft', '&dayView=receipt&publicationId=private',
    '&dayView=draft&publicationId='+id, '&dayView=receipt&publicationId='+id+'&publicationId='+slot]) {
    expect(workspaceReturn(work+detail, brands)).toBeNull();
  }
});
