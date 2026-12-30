/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { isPlatformId } from './platforms';
import { isWorkspaceTab, pageName } from './workspace-pages';
import { workspaceHref, WORKSPACE_PATH, type WorkspaceView } from './workspace-url';
import type { BrandSummary } from './workspace-types';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const sample = /^sample-(?:bakery|plants)$/;

const validSlot = (tab: string, slot: string) => uuid.test(slot)
  || (tab === 'works' && slot.startsWith('work-') && uuid.test(slot.slice(5)));

/** Use the resolved view, never copy the address bar, which may include unrelated private parameters. */
export function libraryHrefForView(view: WorkspaceView | null, slot: string | null) {
  const returnTo = view ? workspaceHref({ businessId: view.brand.id, tab: view.tab, platform: view.platform })
    + (slot && validSlot(view.tab, slot) ? '&slot=' + slot : '') : WORKSPACE_PATH;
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
    || (platform !== 'all' && !isPlatformId(platform)) || (slot !== null && !validSlot(tab, slot))) return null;
  const href = workspaceHref({ businessId, tab, platform }) + (slot ? '&slot=' + slot : '');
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
