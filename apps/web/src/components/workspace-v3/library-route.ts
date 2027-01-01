/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { isPlatformId } from './platforms';
import { isWorkspaceTab, pageName } from './workspace-pages';
import { workspaceHref, WORKSPACE_PATH, type WorkspaceView } from './workspace-url';
import type { BrandSummary } from './workspace-types';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const sample = /^sample-(?:bakery|plants)$/;

const validSlot = (tab: string, slot: string) => uuid.test(slot)
  || (tab === 'works' && slot.startsWith('work-') && uuid.test(slot.slice(5)));

// Daily tasks can be the only way to resolve a work outside the current plan.
function workDetail(tab: string, slot: string | null, params?: URLSearchParams) {
  if (slot === null) return '';
  if (!validSlot(tab, slot)) return null;
  const detail = '&slot=' + slot;
  if (tab !== 'works' || !params?.has('dayView')) return detail;
  if (params.getAll('dayView').length !== 1 || params.getAll('publicationId').length > 1) return null;
  const panel = params.get('dayView'), publication = params.get('publicationId');
  if (panel === 'draft' && publication === null) return detail + '&dayView=draft';
  if (panel !== 'receipt' || (publication !== null && !uuid.test(publication))) return null;
  return detail + '&dayView=receipt' + (publication ? '&publicationId=' + publication : '');
}

/** Use the resolved view, never copy the address bar, which may include unrelated private parameters. */
export function libraryHrefForView(view: WorkspaceView | null, slot: string | null, params?: URLSearchParams) {
  const sameBrand = !params?.has('business') || params.get('business') === view?.brand.id;
  const returnTo = view ? workspaceHref({ businessId: view.brand.id, tab: view.tab, platform: view.platform })
    + (workDetail(view.tab, sameBrand ? slot : null, params) ?? '') : WORKSPACE_PATH;
  return '/app/library?' + new URLSearchParams({ returnTo });
}

function adjacentUrl() {
  const navigation = window.navigation;
  const index = navigation?.currentEntry?.index;
  // A referrer may predate multiple in-app navigations and name a different brand.
  if (index == null || index < 1) return null;
  return navigation.entries()[index - 1]?.url ?? null;
}

/** Use only the adjacent entry, never a last-visited account shared between tabs. */
export function previousWorkspace() {
  return workspacePathFromHistory(adjacentUrl(), window.location.origin);
}

// Replacing the library entry with the exact review immediately behind it would
// duplicate the dialog. Only reuse a verified, byte-for-byte identical destination.
export function isPreviousReview(href: string) {
  const params = new URL(href, window.location.origin).searchParams;
  return params.get('tab') === 'review' && !!params.get('slot') && adjacentUrl() === window.location.origin + href;
}

export function workspacePathFromHistory(previous: string | null | undefined, origin: string) {
  if (!previous) return null;
  let url: URL;
  try { url = new URL(previous); } catch { return null; }
  if (url.origin !== origin || url.pathname !== WORKSPACE_PATH) return null;
  return destination(url.searchParams, false)?.href ?? null;
}

function destination(params: URLSearchParams, allowSample: boolean) {
  const businessId = params.get('business'), tab = params.get('tab'), platform = params.get('platform'), slot = params.get('slot');
  if (['business', 'tab', 'platform', 'slot'].some(key => params.getAll(key).length > 1)
    || !businessId || (!uuid.test(businessId) && !(allowSample && sample.test(businessId))) || !isWorkspaceTab(tab)
    || (platform !== 'all' && !isPlatformId(platform))) return null;
  const detail = workDetail(tab, slot, params);
  if (detail === null) return null;
  const href = workspaceHref({ businessId, tab, platform }) + detail;
  return { businessId, tab, platform, href } as const;
}

/** Rebuild and authorize the destination. An explicit return address always takes precedence. */
export function workspaceReturn(target: string, brands: readonly BrandSummary[], previous?: string | null) {
  const generic = target === WORKSPACE_PATH;
  if (generic) {
    if (!previous) return { href: WORKSPACE_PATH, label: '返回上一页' };
    target = previous;
  }
  if (!target.startsWith(WORKSPACE_PATH + '?')) return null;
  const resolved = destination(new URLSearchParams(target.slice(WORKSPACE_PATH.length + 1)), !generic);
  if (!resolved || target !== resolved.href) return null;
  const { businessId, tab, platform, href } = resolved;
  const platforms = brands.find(brand => brand.id === businessId)?.platforms.map(account => account.platform);
  if (!platforms && !sample.test(businessId)) return null;
  if (platforms && platform !== 'all' && !platforms.includes(platform)) return null;
  return { href, label: generic ? '返回上一页' : '返回' + pageName(tab, platform, platforms ?? []) };
}
