/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Keep one return trip in this tab, independent of the directory request's lifetime.
type Trip = { owner: string; query: string; platform: string };
const key = 'library-filter-handoff';
let trip = takeFilters();

// A dirty editor must navigate the whole page to recheck permissions. Bridge only that navigation.
export function carryLibraryFilters(href: string) {
  if (!trip || (!trip.query && !trip.platform)) return;
  try { sessionStorage.setItem(key, JSON.stringify({ href, ...trip })); }
  catch { /* Optional filters must never block returning to a draft. */ }
}

function takeFilters(): Trip | undefined {
  if (typeof window === 'undefined') return;
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return;
    sessionStorage.removeItem(key);
    const { href, owner, query, platform } = JSON.parse(raw);
    if (href === location.href && location.pathname === '/app/library' && owner && typeof owner === 'string'
      && typeof query === 'string' && typeof platform === 'string') return { owner, query, platform };
  } catch { /* Ignore malformed or unavailable tab storage. */ }
}

export function libraryTrip(owner: string) {
  return trip?.owner === owner ? trip : undefined;
}

export function rememberLibraryTrip(value?: Trip) {
  trip = value;
}
