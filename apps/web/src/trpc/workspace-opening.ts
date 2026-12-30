/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */

// This exact, input-free GET is the first httpBatchLink request on a full, default workspace visit.
// The route verifies the session cookie with getUser(), including when there is no bearer header.
// Do not guess an account or interpret any results here. Let tRPC handle all statuses, including 207.
const firstBatch = '/api/trpc/user.getEntitlements,user.getUserProfile,opc.businesses,firstLoop.access,'
  + 'credits.getBalance,workspaceV3.summary,workspaceV3.access?batch=1&input=%7B%7D';

export const WORKSPACE_OPENING_SCRIPT = String.raw`(() => {
  if (location.pathname !== '/app/workspace' || location.search || window.__workspaceTransportReady) return;
  const session = () => document.cookie.split(';').map(c => c.trim()).filter(c => /^sb-.+-auth-token(?:\.\d+)?=/.test(c)).join(';');
  const initial = session();
  if (!initial) return;
  const url = '${firstBatch}';
  const request = fetch(url, { mode: 'same-origin', cache: 'no-store' }).catch(() => null);
  const started = performance.now();
  const lifetime = 10000;
  let active = true;
  const discard = () => {
    active = false;
    removeEventListener('pagehide', discard);
    clearTimeout(timer);
    delete window.__takeWorkspaceOpening;
  };
  addEventListener('pagehide', discard, { once: true });
  const timer = setTimeout(discard, lifetime);
  const valid = () => active && initial === session()
    && location.pathname === '/app/workspace' && !location.search;
  window.__takeWorkspaceOpening = async input => {
    delete window.__takeWorkspaceOpening;
    try {
      if (input !== url || performance.now() - started >= lifetime || !valid()) return null;
      clearTimeout(timer);
      const response = await request;
      return valid() ? response : null;
    } finally {
      discard();
    }
  };
})()`;

declare global {
  interface Window {
    __workspaceTransportReady?: boolean;
    __takeWorkspaceOpening?: (input: string) => Promise<Response | null>;
  }
}

// Only the first shared batch can claim the early read. No application cache or cross-navigation reuse.
export const openingFetch: typeof fetch = async (input, init) => {
  if (typeof window !== 'undefined' && window.__takeWorkspaceOpening) {
    const response = await window.__takeWorkspaceOpening(init?.method === 'GET' ? String(input) : '');
    init?.signal?.throwIfAborted();
    if (response) return response;
  }
  return fetch(input, init);
};
