'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useMemo, useSyncExternalStore } from 'react';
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
type Entry = { from?: unknown; sheet?: unknown };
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
const snapshot = () => JSON.stringify({ search: window.location.search, ...readEntry() });

function write(method: 'pushState' | 'replaceState', href: string, entry: Entry) {
  window.history[method]({ [KEY]: entry }, '', href);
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
