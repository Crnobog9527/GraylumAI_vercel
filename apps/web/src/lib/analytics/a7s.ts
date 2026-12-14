/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */

import { analyticsAllowed, refusalPersisted } from './consent';
import { isPublicStatsPath } from './routes';

/**
 * ANALYTICS-A7S (Owner 2026-12-14, replaces pvuv.ai's page views): the A7s tracker in the browser. The queue stub is in the
 * shared <head> (RootDocument, A7S_STUB_SCRIPT); the tracker tag below is added to <head> once, and only when our consent
 * module allows statistics and the page is a public one, so it keeps the consent rules pvuv.ai followed. The tracker counts
 * page loads and route changes itself: nothing here sends a page view. It keeps one random id in local storage (`a7s_vid`);
 * a refusal removes it and reloads the page, where the tracker is no longer added. Every event passes `filterGraylumA7s`
 * first (data-before-send): nothing goes while statistics are not allowed or from a logged-in, money or token page.
 */
export const A7S_SITE = 's_5viuq3kv';
export const A7S_SCRIPT_URL = 'https://a7s.ai/js/a7s-quality-privacy.js';
export const A7S_STUB_SCRIPT = 'window.a7s=window.a7s||function(){(window.a7s.q=window.a7s.q||[]).push(arguments)};';
const FILTER_NAME = 'filterGraylumA7s';
const TAG_ID = 'a7s-tracker';

type A7sEvent = { name?: string; url?: string; referrer?: string; props?: Record<string, unknown> };
type A7sFn = ((...args: unknown[]) => unknown) & { q?: unknown[][] };
declare global {
  interface Window {
    a7s?: A7sFn;
    filterGraylumA7s?: (event: A7sEvent) => A7sEvent | null;
  }
}

let inserted = false;

function decodeSafe(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

/** An address with its origin and path only (an outbound link's query or fragment can carry anything). */
function originAndPath(href: string): string | null {
  try {
    const url = new URL(href);
    return url.protocol === 'https:' || url.protocol === 'http:' ? `${url.origin}${url.pathname}` : null;
  } catch {
    return null;
  }
}

/** The tracker's last word before it sends: null cancels the event. */
export function filterA7sEvent(event: A7sEvent): A7sEvent | null {
  try {
    if (!analyticsAllowed() || typeof event?.url !== 'string') return null;
    if (!isPublicStatsPath(decodeSafe(new URL(event.url).pathname))) return null;
    if (event.props && typeof event.props.url === 'string') {
      const kept = originAndPath(event.props.url);
      if (kept) event.props.url = kept; else delete event.props.url;
    }
    return event;
  } catch {
    return null;
  }
}

/** The tracker's storage (its visitor id), removed on refusal. `a7s_ignore` is the team's own opt-out and stays. */
export function clearA7sStorage(): void {
  for (const store of ['localStorage', 'sessionStorage'] as const) {
    try {
      const area = window[store];
      for (const key of Object.keys(area)) if (key.startsWith('a7s') && key !== 'a7s_ignore') area.removeItem(key);
    } catch {
      // No storage (tests, private mode): nothing to remove.
    }
  }
}

function insertTracker(): void {
  if (inserted || document.getElementById(TAG_ID)) { inserted = true; return; }
  window.filterGraylumA7s = filterA7sEvent;
  const script = document.createElement('script');
  script.id = TAG_ID;
  // The tag as A7s configured it for this site (same attributes, same order), plus our consent and page filter.
  script.defer = true;
  script.setAttribute('data-site', A7S_SITE);
  script.setAttribute('data-scroll-depth', '');
  script.setAttribute('data-outbound-links', '');
  script.setAttribute('data-url-privacy', 'standard');
  script.setAttribute('referrerpolicy', 'no-referrer');
  script.setAttribute('data-before-send', FILTER_NAME);
  script.src = A7S_SCRIPT_URL;
  document.head.appendChild(script);
  inserted = true;
}

/**
 * Bring the tracker in line with consent and the current page; called on every address change and consent change.
 * `reload` runs only when a running tracker has to go because statistics were refused or withdrawn.
 */
export function syncA7s(pathname: string, reload: () => void = () => window.location.reload()): void {
  if (typeof window === 'undefined') return;
  if (!analyticsAllowed()) {
    if (inserted) {
      clearA7sStorage();
      // Reload only when the refusal survives it; until then the filter keeps every event from being sent.
      if (refusalPersisted()) {
        inserted = false;
        reload();
      }
    }
    return;
  }
  if (!inserted && isPublicStatsPath(pathname)) insertTracker();
}

/** Test hook. */
export function resetA7sForTests(): void {
  inserted = false;
}
