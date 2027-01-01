'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useEffectEvent, useLayoutEffect, useMemo, useSyncExternalStore } from 'react';
import { carryLibraryFilters } from '@/lib/library-trip';
import type { Origin } from './workspace-pages';

/**
 * The address and this history entry are the shell's state: which brand, page and platform (the address), the page this entry was
 * opened from and the sheet that is open on it (the entry's own state). So a reload, a shared link and the browser's or the
 * phone's back all show the right thing, and back closes an open sheet before it leaves the page: opening one adds an entry.
 *
 * Next's router keeps its own keys in history.state; its pushState and replaceState add them to what is given here.
 */
const SHEETS = ['menu', 'brands', 'platforms'] as const;
export type WorkspaceSheet = (typeof SHEETS)[number];
type Entry = { depth?: number; from?: unknown; sheet?: unknown };
const KEY = 'workspaceV3';

let closing = false;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('popstate', listener);
  return () => { listeners.delete(listener); window.removeEventListener('popstate', listener); };
}
function readEntry(): Entry {
  const state: unknown = window.history.state;
  const entry = state && typeof state === 'object' ? (state as Record<string, unknown>)[KEY] : null;
  return entry && typeof entry === 'object' ? entry : {};
}
// The address changes before popstate. A concurrent render must not tear down a dirty pane in that gap.
let protectedSearch: string | undefined;
const snapshot = () => JSON.stringify({ search: protectedSearch ?? window.location.search, ...readEntry() });

// A single editor is mounted in the keyed workspace pane. Sheet changes keep it mounted.
let canLeave: (() => boolean) | undefined;
export function useWorkspaceLeaveGuard(dirty: boolean, pending: boolean, libraryTrip?: () => boolean) {
  const remember = useEffectEvent(() => libraryTrip?.());
  const canReturn = !!libraryTrip;
  useLayoutEffect(() => {
    if (!dirty && !pending && !canReturn) return;
    if (dirty || pending) protectedSearch = location.search;
    const href = location.href;
    const state = history.state;
    const navigation = (window as { navigation?: { currentEntry?: { index: number } } }).navigation;
    const index = navigation?.currentEntry?.index ?? readEntry().depth;
    const check = () => !pending && (!dirty || window.confirm('本页有未保存的修改。确定放弃并离开？'));
    if (dirty || pending) canLeave = check;
    const unload = (event: BeforeUnloadEvent) => {
      if (!dirty && !pending) return;
      event.preventDefault();
      event.returnValue = true;
    };
    const pop = (event: PopStateEvent) => {
      if (location.href === href) return;
      if (check()) {
        protectedSearch = undefined;
        // Window subscribers may already have read the protected address during this popstate.
        listeners.forEach(listener => listener());
        return;
      }
      // popstate cannot be cancelled. Restore the editor before the shell observes the other URL.
      event.stopImmediatePropagation();
      const destination = navigation?.currentEntry?.index ?? readEntry().depth;
      if (index !== undefined && destination !== undefined && index !== destination) history.go(index - destination);
      else history.pushState(state, '', href);
    };
    const link = (event: MouseEvent) => {
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const a = event.target instanceof Element && event.target.closest('a');
      // Account tabs already use write(). Global links can also leave the editor on the same path.
      if (!a || a.target === '_blank' || a.origin !== location.origin || a.hasAttribute('data-workspace-link')) return;
      if (!pending && a.pathname === '/app/library' && canReturn) {
        if (!dirty) {
          remember();
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (!window.confirm('在当前标签页暂存修改并前往资料库？返回后仍需保存稿件。')) return;
        if (!remember()) {
          window.alert('无法暂存修改，请先保存稿件再前往资料库。');
          return;
        }
        // Force a fresh permission and canvas read on return, even with a cached Next route.
        window.removeEventListener('beforeunload', unload);
        carryLibraryFilters(a.href);
        window.location.assign(a.href);
        return;
      }
      if (!dirty && !pending) return;
      if (a.pathname === location.pathname) {
        if (a.search === location.search) return;
        event.preventDefault();
        event.stopPropagation();
        const { sheet, from } = readEntry();
        write(sheet ? 'replaceState' : 'pushState', a.href, { from });
      } else if (!check()) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    if (dirty || pending) {
      window.addEventListener('beforeunload', unload);
      window.addEventListener('popstate', pop, true);
    }
    document.addEventListener('click', link, true);
    return () => {
      protectedSearch = undefined;
      canLeave = undefined;
      window.removeEventListener('beforeunload', unload);
      window.removeEventListener('popstate', pop, true);
      document.removeEventListener('click', link, true);
    };
  }, [dirty, pending, canReturn]);

  // Switching to a derived work can replace the editor without changing the address.
  return (next: () => void) => {
    if (canLeave && !canLeave()) return;
    const guard = canLeave;
    canLeave = undefined;
    try { next(); } finally { canLeave = guard; }
  };
}

function write(method: 'pushState' | 'replaceState', href: string, entry: Entry) {
  if (!entry.sheet && new URL(href, location.href).href !== location.href) {
    if (canLeave && !canLeave()) return;
    protectedSearch = undefined;
  }
  // Browsers without the Navigation API still need the direction of a cancelled traversal.
  const previous = readEntry();
  const depth = previous.depth ?? 0;
  if (previous.depth === undefined && method === 'pushState') {
    history.replaceState({ ...history.state, [KEY]: { ...previous, depth } }, '', location.href);
  }
  window.history[method]({ [KEY]: { ...entry, depth: depth + Number(method === 'pushState') } }, '', href);
  listeners.forEach(listener => listener());
}

/** Whether back stays on this site. Older browsers without the Navigation API: only what the referrer proves. */
export function canGoBackHere(): boolean {
  const navigation = (window as { navigation?: { canGoBack?: unknown } }).navigation;
  if (typeof navigation?.canGoBack === 'boolean') return navigation.canGoBack;
  return window.history.length > 1 && document.referrer.startsWith(window.location.origin + '/');
}

/** The shell only renders in the browser (workspace-gate.tsx), so the server's snapshot is never shown. */
export function useWorkspaceHistory() {
  const raw = useSyncExternalStore(subscribe, snapshot, () => '{"search":""}');
  return useMemo(() => {
    const { search, from, sheet } = JSON.parse(raw) as { search: string } & Entry;
    return { search, from, sheet: SHEETS.find(name => name === sheet) ?? null };
  }, [raw]);
}

export const workspaceHistory = {
  /** Another page of the shell: a new entry that remembers where it was opened from. */
  open: (href: string, from: Origin) => write('pushState', href, { from }),
  /** The same page seen differently (a platform filter), or going up with nothing behind: no new entry. */
  replace: (href: string, entry: { keepOrigin: boolean }) =>
    write('replaceState', href, entry.keepOrigin ? { from: readEntry().from } : {}),
  /** A page chosen in a sheet takes the sheet's own entry: back returns to the page the sheet was opened on, without the sheet. */
  openFromSheet: (href: string, from: Origin) => write('replaceState', href, { from }),
  openSheet: (sheet: WorkspaceSheet) => {
    if (readEntry().sheet !== sheet) write('pushState', window.location.href, { from: readEntry().from, sheet });
  },
  /** Closing by the button, Esc or the backdrop takes the sheet's entry away again. */
  closeSheet: () => {
    // The step back is not done at once: a second close before it is must not step back again, out of the page.
    if (closing || !readEntry().sheet) return;
    closing = true;
    window.addEventListener('popstate', () => { closing = false; }, { once: true });
    window.history.back();
  },
  back: () => window.history.back(),
};
