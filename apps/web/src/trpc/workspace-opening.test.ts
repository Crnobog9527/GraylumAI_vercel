/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { afterEach, expect, it, vi } from 'vitest';
import { WORKSPACE_OPENING_SCRIPT } from './workspace-opening';

afterEach(() => { vi.useRealTimers(); });

function start() {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<Response>();
  const request = vi.fn<(url: string) => Promise<Response>>().mockReturnValue(pending.promise);
  const document = { cookie: 'analytics=1; sb-test-auth-token.0=one; sb-test-auth-token.1=two' };
  const window: Pick<Window, '__takeWorkspaceOpening'> = {};
  const events = new EventTarget();
  new Function('window', 'location', 'document', 'fetch', 'addEventListener', 'removeEventListener', WORKSPACE_OPENING_SCRIPT)(
    window, { pathname: '/app/workspace', search: '' }, document, request,
    events.addEventListener.bind(events), events.removeEventListener.bind(events),
  );
  const take = window.__takeWorkspaceOpening!;
  const url = request.mock.calls[0]![0];
  return { claim: () => take(url), pending, document, events };
}

it.each(['slow', 'analytics', 'logout', 'leave'])('checks session and navigation after taking a read (%s)', async scenario => {
  const { claim, pending, document, events } = start();
  vi.advanceTimersByTime(2000);
  const read = claim();
  if (scenario === 'slow') vi.advanceTimersByTime(9000);
  if (scenario === 'analytics') document.cookie = 'sb-test-auth-token.0=one; sb-test-auth-token.1=two; analytics=2';
  if (scenario === 'logout') document.cookie = '';
  if (scenario === 'leave') events.dispatchEvent(new Event('pagehide'));
  const response = new Response(null, { status: 403 });
  pending.resolve(response);
  expect(await read).toBe(['logout', 'leave'].includes(scenario) ? null : response);
});

it('discards an unclaimed read after ten seconds', async () => {
  const { claim, pending } = start();
  pending.resolve(new Response());
  vi.advanceTimersByTime(10000);
  expect(await claim()).toBeNull();
});

it.each(['?platform=all&tab=goals', '?business=30000000-0000-4000-a000-000000000000&tab=topics'])(
  'starts the validated workspace address before hydration and discards it on navigation %s', async search => {
    vi.useFakeTimers();
    const request = vi.fn<(url: string) => Promise<Response>>().mockResolvedValue(new Response());
    const window: Pick<Window, '__takeWorkspaceOpening'> = {};
    const location = { pathname: '/app/workspace', search };
    const events = new EventTarget();
    new Function('window', 'location', 'document', 'fetch', 'addEventListener', 'removeEventListener', WORKSPACE_OPENING_SCRIPT)(
      window, location, { cookie: 'sb-test-auth-token=one' }, request,
      events.addEventListener.bind(events), events.removeEventListener.bind(events),
    );
    expect(request.mock.calls[0]?.[0]).toContain('workspaceV3.access');
    location.search = '?tab=works';
    expect(await window.__takeWorkspaceOpening!(request.mock.calls[0][0])).toBeNull();
  });
