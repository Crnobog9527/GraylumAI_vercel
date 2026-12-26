/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { BrandSummary, PlatformId, PlatformScope } from './workspace-types';
import { FIRST_TAB, isWorkspaceTab, type WorkspaceTab } from './workspace-pages';

export const WORKSPACE_PATH = '/app/workspace';
export type WorkspaceView = { brand: BrandSummary; tab: WorkspaceTab; platform: PlatformScope };

/**
 * What the address asks for. A brand, page or platform it does not know (or a platform this brand does not have) falls back to
 * the first brand, 目标 and all platforms. null only when there is no brand at all.
 */
export function viewFromSearch(search: string, brands: readonly BrandSummary[]): WorkspaceView | null {
  const params = new URLSearchParams(search);
  const brand = brands.find(item => item.id === params.get('business')) ?? brands[0];
  if (!brand) return null;
  const tab = params.get('tab');
  const platform = brand.platforms.find(account => account.platform === params.get('platform'))?.platform ?? 'all';
  return { brand, tab: isWorkspaceTab(tab) ? tab : FIRST_TAB, platform };
}

/**
 * What pressing a platform's card shows: only that platform, or all of them when it was already the one. With no account page open
 * (`tab` null) it enters the account on that platform.
 */
export function viewFromCard(now: { tab: WorkspaceTab | null; platform: PlatformScope }, card: PlatformId): { tab: WorkspaceTab; platform: PlatformScope } {
  if (now.tab === null) return { tab: FIRST_TAB, platform: card };
  return { tab: now.tab, platform: now.platform === card ? 'all' : card };
}

export function workspaceHref({ businessId, tab, platform }: { businessId: string; tab: WorkspaceTab; platform: PlatformScope }) {
  return `${WORKSPACE_PATH}?${new URLSearchParams({ business: businessId, tab, platform })}`;
}
