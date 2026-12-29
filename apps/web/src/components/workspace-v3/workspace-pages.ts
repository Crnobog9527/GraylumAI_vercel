/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { PLATFORMS } from './platforms';
import type { PlatformId, PlatformScope } from './workspace-types';

/**
 * The five pages of an account, named here and nowhere else: the tabs, a phone's bottom bar and the back button all read this
 * table. `phone` is the shorter word where the bar has no room.
 */
export const WORKSPACE_TABS = [
  { id: 'goals', name: '目标', phone: '目标' },
  { id: 'topics', name: '选题', phone: '选题' },
  { id: 'works', name: '作品', phone: '作品' },
  { id: 'schedule', name: '发布排期', phone: '排期' },
  { id: 'review', name: '复盘', phone: '复盘' },
] as const;
export type WorkspaceTab = (typeof WORKSPACE_TABS)[number]['id'];
export const FIRST_TAB: WorkspaceTab = 'goals';
export const isWorkspaceTab = (value: unknown): value is WorkspaceTab => WORKSPACE_TABS.some(tab => tab.id === value);

/** 复盘 says what it covers: 「TikTok 复盘」 for one platform (also when the brand has only one), else 「全平台复盘」. */
export function pageName(tab: WorkspaceTab, scope: PlatformScope, platforms: readonly PlatformId[], where: 'name' | 'phone' = 'name') {
  if (tab === 'review') {
    const only = scope !== 'all' ? scope : platforms.length === 1 ? platforms[0] : null;
    return only ? `${PLATFORMS[only].name} 复盘` : '全平台复盘';
  }
  return WORKSPACE_TABS.find(item => item.id === tab)?.[where] ?? '账号';
}

/** The page a history entry was opened from, as it is kept in that entry (workspace-history.ts). Read back as unknown data. */
export type Origin = { fromWork?: boolean; businessId: string; tab: WorkspaceTab; platform: PlatformScope };
export type BackTarget = { label: string; to: 'history' | 'goals' | 'home' };

/**
 * Where the back button goes and what it says. A page of this brand is named; an origin that cannot be named (another brand, a
 * page from outside the shell, a damaged entry) is 「返回上一页」; with nothing behind, it goes up: 目标, then the home page.
 */
export function backTarget({ origin, canGoBack, tab, platform, businessId, platforms }: {
  origin: unknown; canGoBack: boolean; tab: WorkspaceTab; platform: PlatformScope; businessId: string; platforms: readonly PlatformId[];
}): BackTarget {
  if (origin && typeof origin === 'object') {
    const from = origin as Partial<Record<keyof Origin, unknown>>;
    if (from.businessId === businessId && isWorkspaceTab(from.tab)) {
      const scope = platforms.find(platform => platform === from.platform) ?? 'all';
      if (from.tab === tab && (scope === platform || platforms.length === 1)) {
        return { label: '返回上一页', to: 'history' };
      }
      return { label: `返回${pageName(from.tab, scope, platforms)}`, to: 'history' };
    }
    return { label: '返回上一页', to: 'history' };
  }
  if (canGoBack) return { label: '返回上一页', to: 'history' };
  if (tab !== FIRST_TAB) return { label: `返回${pageName(FIRST_TAB, 'all', platforms)}`, to: 'goals' };
  return { label: '返回首页', to: 'home' };
}
