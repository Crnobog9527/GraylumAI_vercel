/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { WORKSPACE_OPENING_SCRIPT } from '@/trpc/workspace-opening';
import { buildWorkspacePage, openTab, ORIGIN } from './__tests__/workspace-test-harness';

const businessId = '30000000-0000-4000-a000-000000000000';
const today = '2026-12-28';
let browser: Browser;
let html: string;

beforeAll(async () => {
  html = await buildWorkspacePage('', `
    import { createElement as h } from 'react';
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { trpc } from '@/trpc/client';
    import { persistQueryCache, restoreQueryCache } from '@/lib/persisted-cache';
    import { transportLink } from '@/trpc/transport-link';
    import AppLayout from '@/app/(zh-hans)/app/layout';
    import { WorkspaceGate } from '@/components/workspace-v3/workspace-gate';
    const client = trpc.createClient({links:[transportLink({url:'/api/trpc',maxItems:10,headers:()=>({})})]});
    const queryClient = new QueryClient({defaultOptions:{queries:{retry:false}}});
    if (window.restorePlan) {
      const owner = window.restorePlan;
      restoreQueryCache(queryClient, owner);
      window.saveReads = () => persistQueryCache(queryClient, owner);
    }
    if (window.warmDirectory) {
      queryClient.setQueryData([['opc','businesses'], {type:'query'}],
        [{businessId:'${businessId}', currentSourceVersionId:'v1',drafts:[{ draftId:'d' }]}]);
      queryClient.setQueryData([['user','getEntitlements'], {type:'query'}], {level:'pro'});
    }
    createRoot(document.getElementById('root')).render(h(trpc.Provider,{client,queryClient},
      h(QueryClientProvider,{client:queryClient},h(AppLayout,null,h(WorkspaceGate)))));
  `);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });

async function open(blank: boolean, plan = true, together = false, documentHtml = html) {
  const tab = await openTab(browser, documentHtml);
  const results: Record<string, unknown> = {
    'workspaceV3.access': { enabled: true },
    'workspaceV3.summary': { source: 'live', brands: blank ? [] : [
      { id: businessId, name: '手作', platforms: [{ platform: 'instagram', name: '手作', fans: 1 }], works: [], asOf: today },
    ] },
    'credits.getBalance': { credits: 1000 },
    'user.getEntitlements': { level: 'pro' },
    'user.getUserProfile': { id: 'new', nickname: '测试' },
    'firstLoop.access': { actor: 'new', localSimulation: false },
    'opc.businesses': blank ? [] : [{ businessId, currentSourceVersionId: 'v1', drafts: [{ draftId: 'd' }] }],
    'opc.catalog': [{ id: 'manual' }],
    'growth.summary': { businessId, today, stage: plan ? { id: 's', number: 1, planRevision: 1, startsOn: today } : null,
      goals: [{ id: 'g', platform: 'instagram', version: 1, weeks: [100, 200, 300, 400], positioningVersionId: 'v1' }],
      days: [], slots: [], lessons: [], tries: [], publications: [], connections: [], undated: [], waiting: [] },
    'opc.library': { businesses: [] },
    'opc.read': { draftId: 'd', snapshot: { state: 'published' }, report: { id: 'v1', available: true } },
  };
  const batches: string[][] = [];
  const directory = Promise.withResolvers<void>();
  await tab.page.route('**/api/trpc/**', async route => {
    const url = new URL(route.request().url());
    const paths = decodeURIComponent(url.pathname.split('/api/trpc/')[1]).split(',');
    batches.push(paths);
    if (together && batches.flat().includes('growth.summary') && batches.flat().includes('opc.read')) directory.resolve();
    if (paths.includes('opc.library') || paths.includes('opc.read') || (together && paths.includes('growth.summary'))) {
      await directory.promise;
    }
    const data = paths.map(path => ({ result: { data: results[path] } }));
    await route.fulfill({ json: url.searchParams.has('batch') ? data : data[0] });
  });
  return { ...tab, batches, release: directory.resolve, results };
}

it('renders the plan while the actual transport still waits for the library and report', async () => {
  const { page, batches, release, close, errors } = await open(false);
  try {
    await page.goto(ORIGIN + '/app/workspace');
    await expect.poll(() => batches.flat()).toEqual(expect.arrayContaining(['growth.summary', 'opc.library', 'opc.read']));
    await ui(page.getByText(/这一段的目标/)).toBeVisible();
    expect(batches.find(paths => paths.includes('growth.summary'))).toEqual(['growth.summary']);
    expect(errors).toEqual([]);
  } finally {
    release();
    await close();
  }
}, 20000);

it('uses the current first-loop grant only once when an empty account opens positioning', async () => {
  const { page, batches, close, errors } = await open(true);
  try {
    await page.goto(ORIGIN + '/app/workspace');
    await ui(page.getByRole('button', { name: '建立定位草稿' })).toBeVisible();
    expect(batches.flat().filter(path => path === 'firstLoop.access')).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

for (const tab of ['topics', 'works', 'goals']) it('shares the first report when opening ' + tab, async () => {
  // Open the default goals page before a plan exists, when it also needs the published report.
  const goals = tab === 'goals';
  for (const together of [false, true, true, true]) {
    const { page, batches, release, close, errors } = await open(false, !goals, together);
    try {
      if (!together) release();
      await page.goto(ORIGIN + '/app/workspace' + (goals ? '' : '?tab=' + tab));
      await ui(page.getByLabel(goals ? '定位画布' : '账号资料和定位')).toBeVisible();
      await page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
      expect(batches.flat().filter(path => path === 'opc.read')).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally { release(); await close(); }
  }
}, 30000);

it.each(['same', 'changed', 'left', 'failed', 'explicit'])('opens before the app script and checks the session (%s)', async scenario => {
  const index = html.indexOf('<script>');
  const app = html.slice(index + '<script>'.length, html.lastIndexOf('</script>'));
  const head = `<link rel="stylesheet" href="/delay.css"><script type="module" async>${WORKSPACE_OPENING_SCRIPT}</script>`;
  const shell = html.slice(0, index).replace('<style>', head + '<style>') + '<script src="/app.js"></script></body></html>';
  const { page, batches, close, release, errors } = await open(false, true, false, shell);
  const start = Promise.withResolvers<void>();
  const cookie = (value: string) => page.context().addCookies([{ name: 'sb-test-auth-token.0', value, url: ORIGIN }]);
  try {
    await cookie('first');
    await page.route('**/delay.css', async route => {
      await start.promise;
      await route.fulfill({ contentType: 'text/css', body: '' });
    });
    await page.route('**/app.js', async route => {
      await start.promise;
      await route.fulfill({ contentType: 'application/javascript', body: app });
    });
    if (scenario === 'failed') {
      await page.route('**/api/trpc/**', route => route.abort(), { times: 1 });
    }
    const early = page.waitForRequest(request => request.url().includes('workspaceV3.access'), { timeout: 5000 });
    const explicit = scenario === 'explicit';
    await page.goto(ORIGIN + '/app/workspace' + (explicit ? '?business=' + businessId : ''), { waitUntil: 'commit' });
    await early;
    if (explicit) {
      await expect.poll(() => batches.flat()).toEqual(expect.arrayContaining(['growth.summary', 'opc.library']));
    } else expect(batches.flat()).not.toContain('growth.summary');
    if (scenario === 'changed') await cookie('second');
    if (scenario === 'left') await page.evaluate(() => dispatchEvent(new Event('pagehide')));
    start.resolve();
    release();
    await ui(page.getByText(/这一段的目标/)).toBeVisible();
    const count = scenario === 'changed' || scenario === 'left' ? 2 : 1;
    expect(batches.flat().filter(name => name === 'workspaceV3.access')).toHaveLength(count);
    expect(batches.flat().filter(name => name === 'growth.summary')).toHaveLength(1);
    if (explicit) expect(batches.flat().filter(name => name === 'opc.library')).toHaveLength(1);
    expect(await page.evaluate(() => '__takeWorkspaceOpening' in window)).toBe(false);
    expect(errors).toEqual([]);
  } finally { start.resolve(); release(); await close(); }
}, 20000);

it('does not preload again when the app has already started', async () => {
  const { page, batches, close, release } = await open(false);
  try {
    await page.context().addCookies([{ name: 'sb-test-auth-token', value: 'first', url: ORIGIN }]);
    release();
    await page.goto(ORIGIN + '/app/workspace');
    await ui(page.getByText(/这一段的目标/)).toBeVisible();
    await page.evaluate(WORKSPACE_OPENING_SCRIPT);
    expect(await page.evaluate(() => '__takeWorkspaceOpening' in window)).toBe(false);
    expect(batches.flat().filter(name => name === 'workspaceV3.access')).toHaveLength(1);
  } finally { await close(); }
}, 20000);

it('uses a cached draft ID in parallel but waits for fresh access to display anything', async () => {
  const {page, batches, close, release, errors} = await open(false);
  const gate = Promise.withResolvers<void>();
  try {
    await page.addInitScript('window.warmDirectory = true');
    await page.route('**/api/trpc/**', async route => {
      if (route.request().url().includes('workspaceV3.access')) await gate.promise;
      await route.fallback();
    });
    release();
    await page.goto(ORIGIN + '/app/workspace?business=' + businessId);
    await expect.poll(() => batches.flat()).toContain('opc.read');
    await ui(page.getByText(/这一段的目标/)).toHaveCount(0);
    gate.resolve();
    await ui(page.getByText(/这一段的目标/)).toBeVisible();
    expect(batches.flat().filter(name => name === 'opc.read')).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally { gate.resolve(); await close(); }
}, 20000);

for (const tab of ['schedule', 'review']) it('shows a verified read-only snapshot before the next summary on ' + tab, async () => {
  const { page, close, errors, results, release } = await open(false);
  const owner = '10000000-0000-4000-a000-000000000000';
  const gate = Promise.withResolvers<void>();
  try {
    release();
    results['user.getUserProfile'] = { id:owner, nickname:'测试' };
    await page.addInitScript(user => {
      Object.assign(window, { restorePlan:user });
      document.cookie = 'sb-test-auth-token=' + encodeURIComponent(JSON.stringify({ access_token:'x.' + btoa(JSON.stringify({ sub:user })) + '.x' }));
    },owner);
    await page.goto(ORIGIN + '/app/workspace?business=' + businessId + '&tab=' + tab);
    const pane = page.locator('[data-workspace-pane]');
    const label = tab === 'schedule' ? '2026年12月' : '每条作品';
    await ui(pane).toContainText(label);
    await page.evaluate('window.saveReads()');
    await page.route('**/api/trpc/growth.summary**', async route => {
      await gate.promise;
      await route.fallback();
    });
    results['user.getUserProfile'] = { id:'someone-else', nickname:'另一个用户' };
    const profile = page.waitForResponse(response => response.url().includes('user.getUserProfile'));
    await page.reload();
    await profile;
    await page.waitForFunction(() => document.body.innerText.includes('正在读取目标和计划'));
    await ui(pane).toHaveCount(0);
    results['user.getUserProfile'] = { id:owner, nickname:'测试' };
    await page.reload();
    await ui(pane).toContainText(label,{ timeout:2500 });
    await ui(pane).toHaveAttribute('inert','');
    gate.resolve();
    await ui(pane).not.toHaveAttribute('inert','');
    await ui(pane).toContainText(label);
    expect(errors).toEqual([]);
  } finally { gate.resolve(); await close(); }
},20000);
