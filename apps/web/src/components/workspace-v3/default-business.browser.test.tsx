/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from './__tests__/workspace-test-harness';

const user = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const key = 'graylum:workspace-default:' + user;
const a = '30000000-0000-4000-a000-000000000000';
const b = '40000000-0000-4000-a000-000000000000';
const today = '2026-12-28';
let browser: Browser;
let html: string;

beforeAll(async () => {
  html = await buildWorkspacePage('', `
    import { Component, createElement as h } from 'react';
    import { createRoot } from 'react-dom/client';
    import Provider from '@/trpc/provider';
    import AppLayout from '@/app/(zh-hans)/app/layout';
    import { WorkspaceGate } from '@/components/workspace-v3/workspace-gate';
    class Boundary extends Component {
      state = {};
      static getDerivedStateFromError(error) { return { error }; }
      render() { return this.state.error ? this.state.error.message : this.props.children; }
    }
    const send = window.fetch;
    window.fetch = (url, init) => {
      window.firstRequest ??= String(url);
      return send(url, init);
    };
    createRoot(document.getElementById('root')).render(h(Provider,null,h(AppLayout,null,h(Boundary,null,h(WorkspaceGate)))));
  `, false, false, {
    'next/navigation': `
      export const usePathname = () => location.pathname;
      export const useRouter = () => ({ push() {}, replace() {}, refresh() {}, prefetch() {} });
      export const useSearchParams = () => new URLSearchParams(location.search);
      export const notFound = () => { throw new Error('NOT_FOUND'); };`,
    '@/lib/supabase': `
      import { readSessionUserIdSync } from '@/lib/session-user';
      const session = { access_token: 'initial', user: { id: readSessionUserIdSync() } };
      const listeners = new Set();
      const auth = {
        getSession: async () => ({ data: { session } }),
        getUser: async () => ({ data: { user: session.user } }),
        onAuthStateChange(fn) {
          listeners.add(fn);
          fn('INITIAL_SESSION', session);
          return { data: { subscription: { unsubscribe: () => listeners.delete(fn) } } };
        },
        async refreshSession() {
          window.refreshes = (window.refreshes || 0) + 1;
          await new Promise(resolve => { window.resume = resolve; });
          session.access_token = 'renewed';
          for (const fn of listeners) fn('TOKEN_REFRESHED', session);
          return { data: { session } };
        },
      };
      export const createClient = () => ({ auth });`,
  });
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });

async function open({
  width = 1280, actor = user, saved = a, ids = [a, b], search = '', denied = '',
  stale = 0, failures = 0, late = false, blocked = false, expired = false,
} = {}) {
  const tab = await openTab(browser, html, { width });
  const { page } = tab;
  await page.addInitScript(({ actor, saved, key, blocked }) => {
    const token = 'x.' + btoa(JSON.stringify({ sub: actor })) + '.x';
    document.cookie = 'sb-test-auth-token=' + encodeURIComponent(JSON.stringify({ access_token: token })) + ';path=/';
    if (saved) localStorage.setItem(key, saved);
    if (blocked) Object.defineProperty(window, 'localStorage', { get() { throw new Error('denied'); } });
    new MutationObserver(() => {
      if (document.getElementById('root')?.textContent?.includes('暂时读不到当前账号的计划')) document.body.dataset.planError = '1';
      if (document.querySelector('[data-workspace-v3]')) document.body.dataset.shown = '1';
    }).observe(document, { childList: true, subtree: true });
  }, { actor, saved, key, blocked });
  const first = Promise.withResolvers<void>();
  const old = Promise.withResolvers<void>();
  const plans: string[] = [];
  const calls: string[] = [];
  const answers: Record<string, unknown> = {
    'workspaceV3.access': { enabled: denied !== 'access' },
    'workspaceV3.summary': { source: 'live', brands: ids.map(id => ({
      id, name: id === a ? '甲业务' : '乙业务', platforms: [{ platform: 'instagram', name: '手作', fans: 1 }], works: [], asOf: today,
    })) },
    'user.getEntitlements': { level: 'pro' },
    'user.getUserProfile': { id: actor, nickname: '测试' },
    'firstLoop.access': { actor, localSimulation: false },
    'opc.businesses': ids.map(businessId => ({ businessId, currentSourceVersionId: 'v1', drafts: [] })),
    'opc.catalog': [{ id: 'manual' }],
    'opc.library': { businesses: [] },
  };
  await page.route('**/api/trpc/**', async route => {
    const url = new URL(route.request().url());
    const paths = decodeURIComponent(url.pathname.split('/api/trpc/')[1]).split(',');
    const input = JSON.parse(url.searchParams.get('input') ?? '{}');
    calls.push(...paths);
    const index = paths.indexOf('growth.summary');
    const businessId = (input[index] ?? input)?.businessId;
    if (index >= 0) {
      plans.push(businessId);
      if (businessId === a && (stale === -1 || (late && plans.length === 1))) await old.promise;
    }
    if (paths.includes('workspaceV3.summary')) await first.promise;
    const refused = expired && (route.request().headers().authorization !== 'Bearer renewed' || denied === 'login');
    const data = paths.map(path => {
      if (refused) return { error: { message: 'expired', code: -32001, data: { httpStatus: 401, code: 'UNAUTHORIZED' } } };
      const status = path === 'user.getEntitlements' && denied === 'member' ? 403
        : path === 'growth.summary' && plans.length <= failures ? 500
        : path === 'growth.summary' && businessId === a && stale > 0 ? stale : 0;
      if (status === 500) return { error: { message: 'temporary', code: -32603, data: { httpStatus: status, code: 'INTERNAL_SERVER_ERROR' } } };
      if (status) return { error: { message: 'refused', code: -32003, data: { httpStatus: status, code: 'FORBIDDEN' } } };
      return { result: { data: path !== 'growth.summary' ? answers[path] : {
        businessId, today, stage: { id: 's', number: 1, planRevision: 1, startsOn: today },
        goals: [{ id: 'g', platform: 'instagram', version: 1, weeks: [100, 200, 300, 400], positioningVersionId: 'v1' }],
        days: [], slots: [], lessons: [], tries: [], publications: [], connections: [], undated: [], waiting: [],
      } } };
    });
    await route.fulfill({ json: url.searchParams.has('batch') ? data : data[0] });
  });
  await page.goto(ORIGIN + '/app/workspace' + search);
  await expect.poll(() => calls).toContain('workspaceV3.summary');
  return { ...tab, calls, plans, releasePlan: old.resolve, release: first.resolve, goal: page.getByText(/这一段的目标/),
    close: async () => { first.resolve(); old.resolve(); await tab.close(); } };
}

for (const width of [1280, 390]) it('starts only the saved plan before admission at ' + width, async () => {
  const t = await open({ width });
  try {
    await expect.poll(() => t.plans).toEqual([a]);
    expect(await t.page.evaluate('window.firstRequest')).toContain('workspaceV3.summary');
    expect(t.calls).not.toContain('opc.library');
    expect(await t.page.locator('body').getAttribute('data-shown')).toBeNull();
    t.release();
    await ui(t.goal).toBeVisible();
    expect(t.plans).toEqual([a]);
    await expect.poll(() => t.calls.filter(p => p === 'opc.library')).toHaveLength(1);
    expect(t.errors).toEqual([]);
  } finally { await t.close(); }
}, 15000);

for (const late of [false, true]) it('recovers once from an early 500, late response: ' + late, async () => {
  const t = await open({ failures: 1, late });
  try {
    await expect.poll(() => t.plans).toEqual([a]);
    t.release();
    if (late) {
      await expect.poll(() => t.calls).toContain('opc.library');
      t.releasePlan();
    }
    await ui(t.goal).toBeVisible();
    expect(t.plans).toEqual([a, a]);
    expect(await t.page.locator('body').getAttribute('data-plan-error')).toBeNull();
  } finally { await t.close(); }
}, 15000);

it('stops after one automatic retry and still lets the user retry', async () => {
  const t = await open({ failures: 2 });
  try {
    await expect.poll(() => t.plans).toEqual([a]);
    t.release();
    await expect.poll(() => t.plans).toEqual([a, a]);
    const error = t.page.getByRole('alert').filter({ hasText: '暂时读不到当前账号的计划' });
    await ui(error).toBeVisible();
    await error.getByRole('button', { name: '重试' }).click();
    await ui(t.goal).toBeVisible();
    expect(t.plans).toEqual([a, a, a]);
  } finally { await t.close(); }
}, 15000);

for (const options of [{ stale: 403 }, { stale: 404 }, { saved: '', failures: 1 }, { search: '?business=' + a, failures: 1 }]) {
  it('keeps the ordinary failure path for ' + JSON.stringify(options), async () => {
    const t = await open(options);
    try {
      t.release();
      await ui(t.page.getByText(/暂时读不到当前账号的计划/)).toBeVisible();
      expect(t.plans).toEqual([a]);
    } finally { await t.close(); }
  }, 15000);
}

for (const stale of [-1, 0, 403, 404, 500]) it('uses the fresh default despite the old read: ' + stale, async () => {
  const t = await open({ ids: stale > 0 ? [b] : [b, a], stale });
  try {
    await expect.poll(() => t.plans).toEqual([a]);
    t.release();
    await ui(t.goal).toBeVisible();
    expect(t.plans).toEqual([a, b]);
    for (const path of ['user.getEntitlements', 'opc.library', 'firstLoop.access', 'workspaceV3.summary']) {
      await expect.poll(() => t.calls.filter(p => p === path)).toHaveLength(1);
    }
    expect(await t.page.evaluate(k => localStorage.getItem(k), key)).toBe(b);
    await ui(t.page.getByRole('alert')).toHaveCount(0);
    expect(t.errors).toEqual([]);
  } finally { await t.close(); }
}, 15000);

for (const options of [{ actor: other }, { saved: 'bad' }, { saved: '' }, { blocked: true }]) {
  it('ignores an unavailable or foreign hint ' + JSON.stringify(options), async () => {
    const t = await open({ ids: [b], ...options });
    try {
      expect(t.plans).toEqual([]);
      t.release();
      await ui(t.goal).toBeVisible();
      expect(t.plans).toEqual([b]);
      if (!options.blocked) expect(await t.page.evaluate(k => localStorage.getItem(k), 'graylum:workspace-default:' + (options.actor ?? user))).toBe(b);
      expect(t.errors).toEqual([]);
    } finally { await t.close(); }
  }, 15000);
}

it('honours the URL but remembers the server default, not the explicitly selected business', async () => {
  const t = await open({ search: '?business=' + b });
  try {
    await expect.poll(() => t.plans).toEqual([b]);
    t.release();
    await ui(t.goal).toBeVisible();
    expect(t.plans).toEqual([b]);
    expect(await t.page.evaluate(k => localStorage.getItem(k), key)).toBe(a);
  } finally { await t.close(); }
}, 15000);

it('forgets a deleted last business without waiting for its plan', async () => {
  const t = await open({ ids: [], stale: -1 });
  try {
    await expect.poll(() => t.plans).toEqual([a]);
    t.release();
    await ui(t.page.getByRole('button', { name: '建立定位草稿' })).toBeVisible();
    expect(await t.page.evaluate(k => localStorage.getItem(k), key)).toBeNull();
    expect(t.calls).not.toContain('opc.library');
  } finally { await t.close(); }
}, 15000);

for (const denied of ['access', 'member']) for (const failures of [0, 1]) it('keeps a plan hidden on refusal: ' + denied + ', failures: ' + failures, async () => {
  const t = await open({ denied, failures });
  try {
    await expect.poll(() => t.plans).toEqual([a]);
    t.release();
    await ui(t.page.getByText(denied === 'access' ? 'NOT_FOUND' : '当前账号没有访问权限。')).toBeVisible();
    expect(await t.page.locator('body').getAttribute('data-shown')).toBeNull();
    expect(t.plans).toEqual([a]);
  } finally { await t.close(); }
}, 15000);

for (const scenario of ['first', 'late batch', 'late plan', 'link', 'rejected']) it('recovers an expired login: ' + scenario, async () => {
  const search = scenario === 'link' ? '?business=' + b : '';
  const t = await open({
    expired: true, search, late: scenario === 'late plan', denied: scenario === 'rejected' ? 'login' : '',
  });
  try {
    await expect.poll(() => t.plans).toEqual([search ? b : a]);
    if (scenario !== 'late batch') t.release();
    await t.page.waitForFunction('window.refreshes === 1');
    // Allow React to process the refusal while renewal is deliberately held.
    await t.page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await ui(t.page.getByTestId('signed-in-shell')).toBeVisible();
    expect(await t.page.locator('body').getAttribute('data-shown')).toBeNull();
    await t.page.evaluate('window.resume()');
    if (scenario === 'late batch') {
      await expect.poll(() => t.plans).toHaveLength(2);
      t.release();
    }
    if (scenario === 'late plan') {
      await expect.poll(() => t.plans).toHaveLength(2);
      t.releasePlan();
    }
    if (scenario === 'rejected') {
      await ui(t.page.getByRole('button', { name: '重新登录' })).toBeVisible();
      expect(await t.page.locator('body').getAttribute('data-shown')).toBeNull();
    } else {
      await ui(t.goal).toBeVisible();
      expect(t.plans).toEqual(search ? [b, b] : [a, a]);
      await ui(t.page.getByRole('alert')).toHaveCount(0);
    }
    expect(t.page.url()).toBe(ORIGIN + '/app/workspace' + search);
    expect(await t.page.evaluate('window.refreshes')).toBe(1);
    expect(t.calls.filter(path => path === 'workspaceV3.access')).toHaveLength(2);
    await ui(t.page.getByText('NOT_FOUND')).toHaveCount(0);
    expect(t.errors).toEqual([]);
  } finally { await t.close(); }
}, 15000);
