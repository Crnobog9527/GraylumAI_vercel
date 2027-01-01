/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */

// This exact, input-free GET is the first httpBatchLink request on a full, default workspace visit.
// The route verifies the session cookie with getUser(), including when there is no bearer header.
// Do not guess an account or interpret any results here. Let tRPC handle all statuses, including 207.
const firstBatch = '/api/trpc/user.getEntitlements,user.getUserProfile,opc.businesses,firstLoop.access,'
  + 'credits.getBalance,workspaceV3.summary,workspaceV3.access?batch=1&input=%7B%7D';

export const WORKSPACE_OPENING_SCRIPT = String.raw`(() => {
  if (location.pathname !== '/app/workspace' || window.__workspaceTransportReady) return;
  const search = location.search;
  const params = new URLSearchParams(search);
  if ([...params.keys()].some(k => !['business','platform','tab','slot'].includes(k) || params.getAll(k).length !== 1)) return;
  const businessId = params.get('business');
  if (businessId !== null && !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(businessId)) return;
  const session = () => document.cookie.split(';').map(c => c.trim()).filter(c => /^sb-.+-auth-token(?:\.\d+)?=/.test(c)).join(';');
  const initial = session();
  if (!initial) return;
  const url = '${firstBatch}';
  const reads = new Map();
  const start = path => reads.set(path, fetch(path, { mode: 'same-origin', cache: 'no-store' }).catch(() => null));
  start(url);
  if (businessId) {
    const read = (name, input) => start('/api/trpc/' + name + '?batch=1&input=' + encodeURIComponent(JSON.stringify({0:input})));
    read('growth.summary', {businessId});
    read('opc.library', {search:'',from:null,to:null});
  }
  const started = performance.now();
  const lifetime = 10000;
  let active = true;
  let pending = 0;
  const discard = () => {
    active = false;
    removeEventListener('pagehide', discard);
    clearTimeout(timer);
    delete window.__takeWorkspaceOpening;
  };
  addEventListener('pagehide', discard, { once: true });
  const timer = setTimeout(discard, lifetime);
  const valid = () => active && initial === session()
    && location.pathname === '/app/workspace' && location.search === search;
  window.__takeWorkspaceOpening = async input => {
    const request = reads.get(input);
    if (!request) return null;
    reads.delete(input);
    pending++;
    if (!reads.size) {
      delete window.__takeWorkspaceOpening;
      clearTimeout(timer);
    }
    try {
      if (performance.now() - started >= lifetime || !valid()) return null;
      const response = await request;
      return valid() ? response : null;
    } finally {
      pending--;
      if (!pending && !reads.size) discard();
    }
  };
})()`;

declare global {
  interface Window {
    __workspaceTransportReady?: boolean;
    __takeWorkspaceOpening?: (input: string) => Promise<Response | null>;
  }
}

// Only the exact opening requests can claim each read once. No application cache or cross-navigation reuse.
export const openingFetch: typeof fetch = async (input, init) => {
  if (typeof window !== 'undefined' && window.__takeWorkspaceOpening) {
    const response = await window.__takeWorkspaceOpening(init?.method === 'GET' ? String(input) : '');
    init?.signal?.throwIfAborted();
    if (response) return response;
  }
  return fetch(input, init);
};
