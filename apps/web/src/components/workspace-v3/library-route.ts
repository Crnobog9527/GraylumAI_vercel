/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { isPlatformId } from './platforms';
import { isWorkspaceTab, pageName } from './workspace-pages';
import { workspaceHref, WORKSPACE_PATH, type WorkspaceView } from './workspace-url';
import type { BrandSummary } from './workspace-types';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const sample = /^sample-(?:bakery|plants)$/;

/** Use the resolved view, never copy the address bar, which may include unrelated private parameters. */
export function libraryHrefForView(view: WorkspaceView | null, slot: string | null) {
  const returnTo = view ? workspaceHref({ businessId: view.brand.id, tab: view.tab, platform: view.platform })
    + (slot && uuid.test(slot) ? '&slot=' + slot : '') : WORKSPACE_PATH;
  return '/app/library?' + new URLSearchParams({ returnTo });
}

/** Accept only addresses the workspace can produce. Rebuild the path to exclude extra keys, fragments and duplicates. */
export function workspaceReturn(target: string, brands: readonly BrandSummary[]) {
  if (target === WORKSPACE_PATH) return { href: WORKSPACE_PATH, label: '返回上一页' };
  if (!target.startsWith(WORKSPACE_PATH + '?')) return null;
  const params = new URLSearchParams(target.slice(WORKSPACE_PATH.length + 1));
  const businessId = params.get('business'), tab = params.get('tab'), platform = params.get('platform'), slot = params.get('slot');
  if (!businessId || (!uuid.test(businessId) && !sample.test(businessId)) || !isWorkspaceTab(tab)
    || (platform !== 'all' && !isPlatformId(platform)) || (slot !== null && !uuid.test(slot))) return null;
  const href = workspaceHref({ businessId, tab, platform }) + (slot ? '&slot=' + slot : '');
  if (target !== href) return null;
  const platforms = brands.find(brand => brand.id === businessId)?.platforms.map(account => account.platform);
  if (!platforms && !sample.test(businessId)) return null;
  if (platforms && platform !== 'all' && !platforms.includes(platform)) return null;
  return { href, label: '返回' + pageName(tab, platform, platforms ?? []) };
}
