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

for (const width of [1440, 1280, 390]) it('isolates goal drafts, delayed answers and history at ' + width, async () => {
  const { page, batches, results, release, close, errors } = await open(false);
  const response = Promise.withResolvers<void>();
  const posts: Array<{ goal: { businessId: string; view: string }; text: string }> = [];
  const queries: string[] = [];
  let denied = false;
  const actor = 'new';
  const sessionId = '00000000-0000-4000-8000-000000000007';
  const brand = { id: businessId, name: '手作', asOf: today, works: [],
    platforms: ['youtube', 'tiktok', 'instagram'].map(platform => ({ platform, name: '手作', fans: 1 })) };
  results['workspaceV3.summary'] = { source: 'live', goalCoachActor: actor, brands: [brand] };
  results['user.getEntitlements'] = { level: 'free' };
  results['runtime.goalConversation'] = { sessionId: null };
  results['runtime.startGoalConversation'] = { sessionId };
  release();
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  await page.route('**/api/turn*', async route => {
    if (route.request().method() === 'POST') {
      posts.push(route.request().postDataJSON());
      await response.promise;
      return route.fulfill({ contentType: 'text/event-stream', body:
        'data: {"type":"opened","turnId":7}\n\ndata: {"type":"text","delta":"仅限视频平台"}\n\ndata: {"type":"result","turnId":7,"body":"仅限视频平台"}\n\n' });
    }
    const url = new URL(route.request().url());
    const { view } = JSON.parse(url.searchParams.get('goal')!);
    queries.push(view);
    if (denied) return route.fulfill({ status: 403, json: { error: 'TURN_SESSION_DENIED' } });
    const messages = view === 'youtube' && !url.searchParams.has('afterSeq') ? [
      { seq: 1, turnId: 7, role: 'user', content: '怎么拍' }, { seq: 2, turnId: 7, role: 'assistant', content: '仅限视频平台' },
    ] : [];
    return route.fulfill({ json: { activeTurn: null, lastTurn: null, messages, calls: [] } });
  });
  const panel = page.getByLabel('目标教练', { exact: true });
  const input = panel.getByRole('textbox');
  const send = panel.getByRole('button', { name: '发送', exact: true });
  const pick = (platform: string) => page.getByRole('group', { name: '看哪个平台' }).locator('[data-platform=' + platform + ']').click();
  try {
    await page.goto(ORIGIN + '/app/workspace');
    await ui(input).toBeInViewport();
    await ui(send).toBeInViewport();
    await input.fill('所有平台草稿');
    await pick('youtube');
    await ui(input).toHaveValue('');
    await input.fill('怎么拍');
    expect(posts).toHaveLength(0);
    expect(batches.flat()).not.toContain('runtime.startGoalConversation');
    await send.click();
    await expect.poll(() => posts.length).toBe(1);
    await ui(send).toBeDisabled();
    await pick('tiktok');
    await input.fill('短视频草稿');
    results['runtime.goalConversation'] = { sessionId };
    response.resolve();
    await pick('all');
    await ui(input).toHaveValue('所有平台草稿');
    await ui(panel).not.toContainText('仅限视频平台');
    await pick('tiktok');
    await ui(input).toHaveValue('短视频草稿');
    await ui(panel).not.toContainText('仅限视频平台');
    await pick('youtube');
    await ui(panel).toContainText('仅限视频平台');
    await ui(input).toHaveValue('');
    await page.reload();
    await ui(panel).toContainText('仅限视频平台');
    expect(posts).toMatchObject([{ goal: { businessId, view: 'youtube' }, text: '怎么拍' }]);
    expect(batches.flat().filter(n => n === 'runtime.startGoalConversation')).toHaveLength(1);
    expect(queries.length).toBeLessThan(12);
    denied = true;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await ui(panel).toHaveCount(0);
    denied = false;
    await pick('all');
    await ui(input).toHaveValue('');
    await ui(panel).not.toContainText('仅限视频平台');
    await input.fill('换到仍有权限的平台');
    await ui(send).toBeEnabled();
    expect(posts).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally { response.resolve(); await close(); }
}, 25000);

it('does not load a goal conversation before positioning is final or while switched off', async () => {
  for (const enabled of [true, false]) {
    const { page, release, close, errors, results, batches } = await open(false);
    if (enabled) {
      Object.assign(results['workspaceV3.summary'] as object, { goalCoachActor: 'new' });
      results['opc.businesses'] = [{ businessId, currentSourceVersionId: null, drafts: [] }];
    }
    release();
    try {
      await page.goto(ORIGIN + '/app/workspace');
      await ui(page.getByText(/这一段的目标/)).toBeVisible();
      expect(batches.flat().some(n => n.includes('GoalConversation') || n.includes('goalConversation'))).toBe(false);
      await ui(page.getByLabel('目标教练', { exact: true })).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally { await close(); }
  }
}, 20000);

it('recovers a lost stream by reading, and resumes and continues only on explicit clicks', async () => {
  const { page, release, close, errors, results } = await open(false);
  const sessionId = '00000000-0000-4000-8000-000000000077';
  Object.assign(results['workspaceV3.summary'] as object, { goalCoachActor: 'new' });
  results['runtime.goalConversation'] = { sessionId };
  release();
  const posts: { kind: string; text?: string; goal?: object; resumeOf?: number; continueOf?: number }[] = [];
  const cursors: string[] = [];
  const panel = page.getByLabel('目标教练', { exact: true });
  const input = panel.getByRole('textbox');
  await page.route('**/api/turn*', async route => {
    if (route.request().method() === 'POST') {
      posts.push(route.request().postDataJSON());
      if (posts.length === 1) return route.fulfill({ status: 429, json: { error: 'TURN_RATE_LIMITED' } });
      if (posts.length === 2) return route.abort('failed');
      return route.fulfill({ contentType: 'text/event-stream',
        body: 'data: {"type":"result","turnId":9,"body":"接着做"}\n\n' });
    }
    const params = new URL(route.request().url()).searchParams;
    const cursor = Number(params.get('afterSeq'));
    cursors.push(params.get('afterSeq') ?? 'initial');
    const paused = posts.length === 2;
    const history = [
      { role: 'assistant', turnId: 1, content: '已保存' },
      { role: 'user', turnId: 7, content: '开始' },
      { role: 'assistant', turnId: 8, content: '只答了一半', balanceCut: true },
      { role: 'assistant', turnId: 9, content: '接着做' },
    ];
    const end = posts.length < 3 ? 1 : posts.length;
    const messages = history.map((m, i) => ({ ...m, seq: i + 1 })).slice(cursor, end);
    return route.fulfill({ json: { messages, calls: [], lastTurn: null, activeTurn:
      paused ? { kind: 'chat', state: 'paused', turnId: 7, pauseReason: 'waiting_credits' } : null } });
  });
  try {
    await page.goto(ORIGIN + '/app/workspace');
    await ui(panel).toContainText('已保存');
    await input.fill('开始');
    const send = panel.getByRole('button', { name: '发送' });
    await page.evaluate(() => Object.defineProperty(navigator, 'onLine', { value: false, configurable: true }));
    await send.click();
    await ui(panel).toContainText('网络不可用');
    await ui(input).toHaveValue('开始');
    expect(posts).toHaveLength(0);
    await page.evaluate(() => Reflect.deleteProperty(navigator, 'onLine'));
    await send.click();
    await ui(panel).toContainText('发送太频繁');
    await ui(input).toHaveValue('开始');
    await send.click();
    await ui(panel).toContainText('这一轮已暂停');
    expect(posts).toHaveLength(2);
    await panel.getByRole('button', { name: '继续', exact: true }).click();
    await ui(panel).toContainText('只答了一半');
    await panel.getByRole('button', { name: /继续$/ }).click();
    await ui(panel).toContainText('接着做');
    expect(posts.map(p => p.kind)).toEqual(['chat','chat','resume','chat']);
    expect(posts[2]).toMatchObject({ resumeOf: 7 });
    expect(posts[2]).not.toHaveProperty('goal');
    expect(posts[3]).toMatchObject({ continueOf: 8, goal: { businessId, view: 'all' } });
    expect(cursors).toContain('3');
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

async function coachTab() {
  const tab = await open(false);
  const { page, results, release } = tab;
  const brand = { id: businessId, name: '手作', asOf: today, works: [],
    platforms: ['youtube','tiktok'].map(platform => ({ platform, name: '手作', fans: 1 })) };
  results['workspaceV3.summary'] = { source: 'live', goalCoachActor: 'new', brands: [brand] };
  results['runtime.goalConversation'] = { sessionId: '00000000-0000-4000-8000-000000000007' };
  release();
  const panel = page.getByLabel('目标教练', { exact: true });
  const input = panel.getByRole('textbox'), send = panel.getByRole('button', { name: '发送', exact: true });
  const pick = (key: string) => page.getByRole('group', { name: '看哪个平台' }).locator('[data-platform=' + key + ']').click();
  const posts: string[] = [];
  const state = { running: false, failed: false };
  await page.route('**/api/turn*', route => {
    if (route.request().method() === 'POST') {
      posts.push(route.request().postDataJSON().requestId);
      return route.abort('failed');
    }
    const url = new URL(route.request().url());
    const messages = url.searchParams.has('afterSeq') ? [] : [{ seq: 1, turnId: 1, role: 'assistant', content: '旧回答' }];
    return route.fulfill({ json: { messages, calls: [], activeTurn: state.running ? { turnId: 7, state: 'running' } : null,
      lastTurn: state.failed ? { turnId: 7, failureCode: 'turn_provider_busy' } : null } });
  });
  await page.goto(ORIGIN + '/app/workspace');
  await ui(panel).toContainText('旧回答');
  return { ...tab, panel, input, send, pick, posts, state };
}

it('keeps unsent coach drafts across workspace tabs within the same visit', async () => {
  const { page, panel, input, pick, posts, close } = await coachTab();
  const tabs = page.getByRole('navigation', { name: '账号页面' });
  try {
    await input.fill('全部草稿');
    await pick('tiktok');
    await input.fill('平台草稿');
    await tabs.getByText('作品').click();
    await ui(panel).toHaveCount(0);
    await tabs.getByText('目标').click();
    await ui(input).toHaveValue('平台草稿');
    await pick('all');
    await ui(input).toHaveValue('全部草稿');
    expect(posts).toHaveLength(0);
  } finally { await close(); }
}, 20000);

it('discards every draft when a delayed reply denies access on another tab', async () => {
  const { page, panel, input, pick, send, close } = await coachTab();
  const reply = Promise.withResolvers<void>();
  const tabs = page.getByRole('navigation', { name: '账号页面' });
  try {
    await page.route('**/api/turn', async route => {
      await reply.promise;
      return route.fulfill({ status: 403, json: { error: 'TURN_SESSION_DENIED' } });
    });
    await input.fill('全部草稿');
    await pick('youtube');
    await input.fill('平台问题');
    const sent = page.waitForRequest(r => r.method() === 'POST' && r.url().endsWith('/api/turn'));
    await send.click(); await sent;
    await tabs.getByText('作品').click();
    await ui(panel).toHaveCount(0);
    const denied = page.waitForResponse(r => r.status() === 403);
    reply.resolve(); await denied;
    await tabs.getByText('目标').click();
    await ui(input).toHaveValue('');
    await pick('all');
    await ui(input).toHaveValue('');
  } finally { reply.resolve(); await close(); }
}, 20000);

it('preserves the draft on a transient plan, profile or brand refresh, but discards it on account change', async () => {
  const { page, panel, input, results, close } = await coachTab();
  const focus = () => page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('visibilitychange'));
  });
  try {
    await input.fill('还没发送');
    for (const path of ['growth.summary','user.getUserProfile','opc.businesses']) {
      let bad = true;
      await page.route('**/api/trpc/**', r => bad && r.request().url().includes(path) ? r.fulfill({ status: 503, json: {} }) : r.fallback());
      for (const status of [503,200]) {
        const reply = page.waitForResponse(r => r.url().includes(path) && r.status() === status, { timeout: 3500 });
        await focus(); await reply;
        await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        await ui(input).toHaveValue('还没发送');
        bad = false;
      }
    }
    results['user.getUserProfile'] = { id: 'other' };
    await focus();
    await ui(panel).toHaveCount(0);
  } finally { await close(); }
}, 25000);

it('retains undelivered text across a switch and reuses its id only for the same explicit retry', async () => {
  const { page, panel, input, send, pick, posts, close } = await coachTab();
  try {
    await input.fill('请分析'); await send.click();
    await ui(send).toBeEnabled();
    await pick('tiktok'); await ui(input).toHaveValue('');
    const tabs = page.getByRole('navigation', { name: '账号页面' });
    await tabs.getByText('作品').click();
    await ui(panel).toHaveCount(0);
    await tabs.getByText('目标').click();
    await pick('all'); await ui(input).toHaveValue('请分析');
    expect(posts).toHaveLength(1);
    await send.click(); await ui(send).toBeEnabled();
    await input.fill('不同问题'); await send.click();
    await expect.poll(() => posts.length).toBe(3);
    expect(posts[0]).toBeTruthy();
    expect(posts[0]).toBe(posts[1]);
    expect(posts[2]).not.toBe(posts[0]);
  } finally { await close(); }
}, 20000);

it('reads history mid-stream and restores a failed question even when the error was delivered while away', async () => {
  const { page, panel, input, send, pick, close } = await coachTab();
  const gate = Promise.withResolvers<void>();
  try {
    await page.route('**/api/turn', async r => {
      await gate.promise;
      return r.fulfill({ contentType: 'text/event-stream', body: 'data: {"type":"error","turnId":7,"code":"TURN_PROVIDER_BUSY"}\n\n' });
    });
    await pick('youtube'); await ui(panel).toContainText('旧回答');
    await input.fill('原问题'); await send.click();
    await pick('tiktok'); await ui(panel).not.toContainText('原问题');
    await pick('youtube'); await ui(panel).toContainText('旧回答', { timeout: 2000 });
    await ui(panel).toContainText('原问题'); await ui(send).toBeDisabled();
    await pick('tiktok'); gate.resolve(); await ui(panel).not.toContainText('模型服务繁忙');
    await pick('youtube'); await ui(panel).toContainText('模型服务繁忙');
    await ui(input).toHaveValue('原问题');
  } finally { gate.resolve(); await close(); }
}, 20000);

for (const opened of [true, false]) it('checks a silent stream before dropping it and restores a failed turn, opened=' + opened, async () => {
  const { state, page, panel, send, input, close } = await coachTab();
  try {
    await page.evaluate(opened => {
      const original = window.fetch.bind(window);
      window.fetch = (url, options) => {
        if (options?.method !== 'POST' || !String(url).endsWith('/api/turn')) return original(url, options);
        return Promise.resolve(new Response(new ReadableStream({ start(controller) {
          if (opened) controller.enqueue(new TextEncoder().encode(
            'data: {"type":"opened","turnId":7}\n\ndata: {"type":"text","delta":"已经写出的前半段"}\n\n'));
          options.signal?.addEventListener('abort', () => {
            document.body.dataset.interrupted = 'true';
            controller.error(new DOMException('stop', 'AbortError'));
          });
        } })));
      };
    }, opened);
    await input.fill('我的长问题');
    state.running = true;
    await send.click();
    await ui(panel).toContainText('我的长问题');
    await page.waitForTimeout(11000);
    await ui(page.locator('body')).not.toHaveAttribute('data-interrupted', 'true');
    if (opened) await ui(panel).toContainText('已经写出的前半段');
    await ui(panel).toContainText('我的长问题');
    state.running = false;
    state.failed = true;
    await ui(panel).toContainText('模型服务繁忙');
    await ui(input).toHaveValue('我的长问题');
    await ui(send).toBeEnabled();
    await ui(page.locator('body')).toHaveAttribute('data-interrupted','true');
  } finally { await close(); }
}, 30000);

it('keeps a dropped question while running and shows a later failure without another POST', async () => {
  const { page, panel, input, send, posts, state, close } = await coachTab();
  try {
    await input.fill('断线前的提问');
    state.running = true;
    const reread = page.waitForResponse(r => r.url().includes('/api/turn?') && r.url().includes('afterSeq'));
    await send.click(); await reread;
    await ui(panel).toContainText('断线前的提问');
    await ui(send).toBeDisabled();
    state.running = false;
    state.failed = true;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await ui(panel).toContainText('模型服务繁忙');
    await ui(input).toHaveValue('断线前的提问');
    await ui(send).toBeEnabled();
    expect(posts).toHaveLength(1);
  } finally { await close(); }
}, 20000);

it('prepends earlier goal messages on scroll without losing the reading position or sending a turn', async () => {
  const { page, panel, posts, close } = await coachTab();
  const cursors: number[] = [];
  try {
    await page.route('**/api/turn?*', r => {
      if (r.request().method() !== 'GET') return r.fallback();
      const before = Number(new URL(r.request().url()).searchParams.get('beforeSeq') ?? 121);
      cursors.push(before);
      const count = Math.min(50, before - 1);
      const messages = Array.from({ length: count }, (_, i) => ({ seq: before - count + i,
        role: 'assistant', content: '历史 ' + (before - count + i), turnId: before - count + i }));
      return r.fulfill({ json: { messages, calls: [], activeTurn: null, lastTurn: null } });
    });
    await page.reload();
    const log = panel.getByRole('log');
    await ui(log.locator('p')).toHaveCount(50);
    for (const n of [100,120]) {
      await log.evaluate(el => { el.scrollTop = 0; });
      await ui(log.locator('p')).toHaveCount(n);
      expect(await log.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    }
    expect(await log.locator('p').allTextContents()).toEqual(Array.from({ length: 120 }, (_, i) => '历史 ' + (i + 1)));
    expect(cursors).toEqual([121,71,21]);
    expect(posts).toEqual([]);
  } finally { await close(); }
}, 20000);

for (const mode of ['dropped', 'silent', 'failed']) it('distinguishes a resumed parent from the new turn before opened: ' + mode, async () => {
  const { page, panel, close, errors } = await coachTab();
  const posts: { kind: string; requestId: string; resumeOf: number }[] = [];
  let done = false;
  try {
    await page.route('**/api/turn*', route => {
      if (route.request().method() === 'POST') {
        posts.push(route.request().postDataJSON());
        if (mode === 'silent') return;
        return route.abort('failed');
      }
      const activeTurn = !posts.length ? { turnId: 7, state: 'paused', pauseReason: 'waiting_credits', updatedAt: 't1' }
        : done ? null : { turnId: 8, state: 'running' };
      // turn_resume_close closes the paused parent as failed/resumed when its successor opens.
      const lastTurn = !posts.length ? { turnId: 1, failureCode: null }
        : !done ? { turnId: 7, closeKind: 'failed', failureCode: 'resumed' }
        : { turnId: 8, failureCode: mode === 'failed' ? 'turn_provider_busy' : null };
      const messages = done && mode !== 'failed' ? [
        { seq: 2, turnId: 8, role: 'user', content: '原问题', requestId: posts[0]!.requestId },
        { seq: 3, turnId: 8, role: 'assistant', content: '续写完成', requestId: posts[0]!.requestId },
      ] : [];
      return route.fulfill({ json: { messages, activeTurn, lastTurn, calls: [] } });
    });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await ui(panel).toContainText('这一轮已暂停');
    const check = page.waitForResponse(r => posts.length > 0 && r.url().includes('/api/turn?'), { timeout: 16000 });
    await panel.getByRole('button', { name: '继续', exact: true }).click();
    await check;
    await ui(panel).not.toContainText('这一轮已暂停');
    await ui(panel).toContainText(/正在思考|正在回复/);
    await ui(panel).not.toContainText(/RESUMED|没有完成/);
    done = true;
    await ui(panel).toContainText(mode === 'failed' ? '模型服务繁忙' : '续写完成', { timeout: 6500 });
    await ui(panel).not.toContainText(/RESUMED|没有完成|正在思考|正在回复/);
    await ui(panel.getByText('续写完成', { exact: true })).toHaveCount(mode === 'failed' ? 0 : 1);
    expect(posts).toMatchObject([{ kind: 'resume', resumeOf: 7 }]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 30000);

it('removes erased global replies on focus without clearing the unsent draft or sending a turn', async () => {
  const { page, panel, input, posts, close } = await coachTab();
  try {
    await input.fill('未发送的全局问题');
    await page.route('**/api/turn?*', route => route.request().method() !== 'GET' ? route.fallback()
      : route.fulfill({ json: { messages: [], calls: [], activeTurn: null, lastTurn: null } }));
    const refreshed = page.waitForResponse(r => r.url().includes('/api/turn?'));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await refreshed;
    await ui(panel).not.toContainText('旧回答');
    await ui(input).toHaveValue('未发送的全局问题');
    expect(posts).toEqual([]);
  } finally { await close(); }
}, 20000);

it('reads one delta per reply in a long goal conversation and does not expand on focus', async () => {
  const { page, panel, input, send, close } = await coachTab();
  const log = panel.getByRole('log').locator('p');
  const reads: string[] = [];
  let total = 400;
  try {
    await page.route('**/api/turn*', async route => {
      if (route.request().method() === 'POST') {
        total += 2;
        return route.fulfill({ contentType: 'text/event-stream',
          body: 'data: ' + JSON.stringify({ type: 'result', turnId: total / 2, body: '历史 ' + total }) + '\n\n' });
      }
      const params = new URL(route.request().url()).searchParams;
      const after = Number(params.get('afterSeq')), before = Number(params.get('beforeSeq') ?? total + 1);
      reads.push(params.get('afterSeq') ?? 'window');
      const start = after ? after + 1 : Math.max(1, before - 50);
      const messages = Array.from({ length: Math.min(50, before - start) }, (_, i) => ({
        seq: start + i, role: (start + i) % 2 ? 'user' : 'assistant', turnId: Math.ceil((start + i) / 2), content: '历史 ' + (start + i),
      }));
      await new Promise(resolve => setTimeout(resolve, 80));
      return route.fulfill({ json: { messages, calls: [], activeTurn: null, lastTurn: null } });
    });
    await page.reload();
    await ui(log).toHaveCount(50);
    reads.length = 0;
    for (let n = 1; n <= 6; n++) {
      await input.fill('提问' + n);
      await send.click();
      await ui(log.last()).toHaveText('历史 ' + (400 + n * 2));
      expect(await log.count()).toBe(50 + n * 2);
    }
    expect(reads).toEqual(['400','402','404','406','408','410']);
    total++;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await ui(log.last()).toHaveText('历史 413');
    await ui(log).toHaveCount(63);
    await ui(log.first()).toHaveText('历史 351');

    const list = panel.getByRole('log');
    await list.evaluate(el => { el.scrollTop = 150; });
    total = 401;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await ui(log.last()).toHaveText('历史 401');
    expect(await list.evaluate(el => el.scrollTop)).toBe(150);

    const reading = page.waitForRequest(r => r.url().includes('/api/turn?'));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await reading;
    await list.evaluate(el => { el.scrollTop = 0; });
    await ui(log.first()).toHaveText('历史 301');
    await ui(log).toHaveCount(101);
  } finally { await close(); }
}, 20000);
