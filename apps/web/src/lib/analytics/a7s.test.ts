import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { A7S_SCRIPT_URL, A7S_STUB_SCRIPT, clearA7sStorage, filterA7sEvent, resetA7sForTests, syncA7s } from './a7s';

const consent = vi.hoisted(() => ({ analytics: false, persisted: true }));
vi.mock('./consent', () => ({ analyticsAllowed: () => consent.analytics, refusalPersisted: () => consent.persisted }));

const ORIGIN = 'https://www.graylum.com';
type Script = { id?: string; src?: string; defer?: boolean; attrs: [string, string][]; setAttribute: (k: string, v: string) => void };

let appended: Script[];
let storage: Map<string, string>;
let win: Record<string, unknown>;

function makeStorage(map: Map<string, string>) {
  return new Proxy({ removeItem: (k: string) => map.delete(k) }, {
    ownKeys: () => [...map.keys()],
    getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
  });
}

beforeEach(() => {
  resetA7sForTests();
  consent.analytics = false;
  consent.persisted = true;
  appended = [];
  storage = new Map([['a7s_vid', 'abc'], ['a7s_ignore', 'true'], ['other', 'x']]);
  win = { location: { href: `${ORIGIN}/pricing` }, localStorage: makeStorage(storage), sessionStorage: makeStorage(new Map()) };
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', {
    getElementById: (id: string) => appended.find(script => script.id === id) ?? null,
    createElement: () => { const s: Script = { attrs: [], setAttribute: (k, v) => { s.attrs.push([k, v]); } }; return s; },
    head: { appendChild: (node: Script) => appended.push(node) },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('A7s tracker loading (ANALYTICS-A7S)', () => {
  it('keeps the stub exactly as A7s gave it', () => {
    expect(A7S_STUB_SCRIPT).toBe('window.a7s=window.a7s||function(){(window.a7s.q=window.a7s.q||[]).push(arguments)};');
  });

  it('adds nothing without statistics consent', () => {
    syncA7s('/pricing');
    expect(appended).toHaveLength(0);
  });

  it('adds nothing on a logged-in or sensitive page', () => {
    consent.analytics = true;
    for (const path of ['/app', '/app/positioning/x', '/admin', '/auth/callback', '/checkout/x']) syncA7s(path);
    expect(appended).toHaveLength(0);
  });

  it('adds the configured tag once on a public page after consent, with the filter in place first', () => {
    consent.analytics = true;
    syncA7s('/pricing');
    syncA7s('/blog/post');
    expect(appended).toHaveLength(1);
    const [tag] = appended;
    expect(tag.defer).toBe(true);
    expect(tag.src).toBe(A7S_SCRIPT_URL);
    expect(A7S_SCRIPT_URL).toBe('https://a7s.ai/js/a7s-quality-privacy.js');
    expect(tag.attrs).toEqual([['data-site', 's_5viuq3kv'], ['data-scroll-depth', ''], ['data-outbound-links', ''],
      ['data-url-privacy', 'standard'], ['referrerpolicy', 'no-referrer'], ['data-before-send', 'filterGraylumA7s']]);
    expect(win.filterGraylumA7s).toBe(filterA7sEvent);
  });

  it('on withdrawal clears the visitor id (not the opt-out flag) and reloads only when the refusal is stored', () => {
    consent.analytics = true;
    syncA7s('/pricing');
    consent.analytics = false;
    consent.persisted = false;
    const reload = vi.fn();
    syncA7s('/pricing', reload);
    expect(reload).not.toHaveBeenCalled();
    expect([...storage.keys()]).toEqual(['a7s_ignore', 'other']);
    consent.persisted = true;
    syncA7s('/pricing', reload);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('clearA7sStorage survives a browser without storage', () => {
    vi.stubGlobal('window', {});
    expect(() => clearA7sStorage()).not.toThrow();
  });
});

describe('A7s event filter', () => {
  it('cancels every event while statistics are not allowed', () => {
    expect(filterA7sEvent({ name: 'pageview', url: `${ORIGIN}/pricing` })).toBeNull();
  });

  it('cancels events from logged-in, sensitive, email- or token-like pages (after a client-side navigation)', () => {
    consent.analytics = true;
    for (const path of ['/app/positioning/x', '/admin/users', '/%61pp/x', '/blog/me@example.com',
      '/share/0123456789abcdef0123456789abcdef0123']) {
      expect(filterA7sEvent({ name: 'pageview', url: `${ORIGIN}${path}` }), path).toBeNull();
    }
    expect(filterA7sEvent({ name: 'pageview' })).toBeNull();
    expect(filterA7sEvent({ name: 'pageview', url: 'not a url' })).toBeNull();
  });

  it('lets public page events through and trims an outbound link to origin and path', () => {
    consent.analytics = true;
    expect(filterA7sEvent({ name: 'pageview', url: `${ORIGIN}/pricing` })).toEqual({ name: 'pageview', url: `${ORIGIN}/pricing` });
    expect(filterA7sEvent({ name: 'outbound', url: `${ORIGIN}/`, props: { url: 'https://example.com/a?email=x#y' } }))
      .toEqual({ name: 'outbound', url: `${ORIGIN}/`, props: { url: 'https://example.com/a' } });
    expect(filterA7sEvent({ name: 'outbound', url: `${ORIGIN}/`, props: { url: 'mailto:x@y.z' } }))
      .toEqual({ name: 'outbound', url: `${ORIGIN}/`, props: {} });
  });
});
