/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

const id = 'fb5c6059-1d9d-4386-a513-9a29b7ab79e8';
const brand = { id, name: '手作', asOf: '2026-12-27', works: [], platforms: [
  { platform: 'instagram', name: '手作', handle: null, fans: 300, weekNewFans: null, readOn: null },
] };
const summary = { source: 'live', brands: [brand] };

// The plan refresh is shared between the page, side rail and confirmation, like the tRPC query cache.
const client = `
  import { useState, useSyncExternalStore } from 'react';
  const businessId = '${id}', version = '40000000-0000-4000-a000-000000000000';
  const data = { platforms: [{ role: 'main', platform: 'Instagram' }], topics: [{ title: '一只杯子怎么做', forWhom: '陶艺爱好者', tests: '开头吸引力' }], content: { pillars: ['手作'] } };
  if (location.search.includes('fourDirections')) data.content.pillars.push('工具', '上釉', '烧制');
  const count = Number(new URLSearchParams(location.search).get('directions'));
  if (count) data.content.pillars = ['手作','工具','上釉','烧制','陶土','拉坯'].slice(0,count);
  if (location.search.includes('sixTopics') || sessionStorage.sixTopics) {
    sessionStorage.sixTopics = 'yes';
    data.content.pillars = ['手作', '工具', '上釉'];
    data.topics = ['一只杯子怎么做', '拉坯要用哪种刀', '透明釉怎么调', '怎样接稳杯把', '修坯刀怎么磨', '釉面为什么开裂'].map((title,i) =>
      ({ title, pillar:data.content.pillars[i % 3], forWhom:'陶艺爱好者', tests:'试验 ' + (i + 1), watch:'收藏数' }));
  }
  if (location.search.includes('shortNames') || sessionStorage.shortNames) {
    sessionStorage.shortNames = 'yes';
    data.content.pillars = data.content.pillars.map(name => name + '（入门）');
  }
  if (location.search.includes('firstOnly') || sessionStorage.firstOnly) {
    sessionStorage.firstOnly = 'yes';
    data.topics[0].pillar = '①';
  }
  const brands = [{ name: '手作', businessId, drafts: [{ draftId: 'earlier' }, { draftId: 'draft' }], currentSourceVersionId: version, isArchived: false }];
  const readers = new Set();
  let snapshot = {
    businessId, today: '2026-12-27', asOf: '2026-12-27T06:00:00Z', slots: [], goals: [], stage: null, tries: [], lessons: [],
    connections: [], publications: [], waiting: [], undated: [], days: [], daysFrom: '2026-12-27',
  };
  if (sessionStorage.testGoal) snapshot = JSON.parse(sessionStorage.testGoal);
  // A server-side commit is not visible in the query cache until a successful refresh.
  let cachedSummary = snapshot;
  window.nextDay = () => { snapshot = {...snapshot, asOf:'2026-12-29T06:00:00Z', today:'2026-12-29'}; refresh(); };
  const refresh = () => { cachedSummary = snapshot; readers.forEach(notify => notify()); return Promise.resolve(answer(snapshot)); };
  trpc.opc.businesses.useQuery = () => ({ ...answer(brands), refetch: async () => answer(brands) });
  trpc.opc.read = { useQuery: ({ draftId }) => {
    const [retried, retry] = useState(false);
    if (retried === 'loading') {
      window.resolveRetry = () => retry(true);
      return { isFetchedAfterMount: true, isPending: true, isFetching: true, isError: false };
    }
    if (window.failCurrentReport && (draftId === 'earlier' || !retried)) {
      const code = draftId === 'earlier' ? 'NOT_FOUND' : 'INTERNAL_SERVER_ERROR';
      return { isFetchedAfterMount: true, isError: true, error: { data: { code } }, refetch: () => retry('loading') };
    }
    return answer({ draftId, snapshot: { state: 'published' },
      report: { available: true, id: draftId === 'draft' ? version : 'old', report: { generatedReport: { data: { data } } } } });
  } };
  trpc.growth.summary.useQuery = () => ({
    ...answer(useSyncExternalStore(notify => { readers.add(notify); return () => readers.delete(notify); }, () => cachedSummary)),
    refetch: refresh,
  });
  trpc.growth.acceptGoals = { useMutation: () => ({ mutateAsync: async input => {
    snapshot = { ...snapshot, goals: input.goals.map(goal => ({ ...goal, version: 1 })),
      stage: { ...input.stage, id: '20000000-0000-4000-a000-000000000000', revision: 1, planRevision: 0 } };
    if (location.search.includes('latePlan')) snapshot.stage.startsOn = '2026-12-13';
    sessionStorage.testGoal = JSON.stringify(snapshot);
  } }) };
  trpc.growth.saveSlots = { useMutation: () => ({ mutateAsync: async input => {
    (window.planRequests ??= []).push(input);
    if (window.pausePlan) {
      window.pausePlan = false;
      await new Promise(resolve => window.finishSaving = resolve);
      throw Error('offline');
    }
    window.savedSlots = input.changes;
    snapshot = { ...snapshot, stage: { ...snapshot.stage, planRevision: 1 },
      slots: input.changes.map(change => ({ ...change.slot, id: change.slotId, workItemId: null, state: 'open', revision: 1 })) };
    sessionStorage.testGoal = JSON.stringify(snapshot);
    if (window.loseResponse) {
      window.readOffline = true;
      throw Error('offline');
    }
  } }) };
  const copies = new Map(), items = new Map(), receipts = new Map();
  trpc.opc.library = { useQuery: () => answer({ businesses: [{ businessId, accounts: [{ items: [...items.values()] }] }] }) };
  if (new URLSearchParams(location.search).has('longTopic')) {
    const platform = new URLSearchParams(location.search).get('platformText') || 'YouTube';
    const fields = [[['goal','目标'],['topic','赛道与内容'],['audience','人群']],
      [['platform','平台'],['reference','对标']], [['limits','投入与限制'],['resources','已有条件']]];
    const steps = fields.map((_, i) => ({ id: 'step-' + i }));
    const information = Object.fromEntries(fields.map((row, i) => [steps[i].id, {
      schema: row.map(([id,title]) => ({ id, title, required: true })),
      values: Object.fromEntries(row.map(([key]) => [key, {
        status: 'confirmed', value: key === 'platform' ? platform : '陶艺'.repeat(200),
      }])),
    }]));
    trpc.firstLoop.access.useQuery = () => answer({ actor: 'u1', localSimulation: true });
    trpc.opc.read.useQuery = ({ draftId }) => answer({ draftId, information,
      snapshot: { state: 'published', workflow: { id: 'sim-blank-seven', kind: 'document', reportGeneration: false, steps } },
      report: { available: true, id: version } });
    trpc.opc.attachDraftAccount = { useMutation: () => ({}) };
    trpc.opc.library = { useQuery: () => answer({ businesses: [{
      businessId, sourceVersionId: version, accounts: [{ platform: 'youtube', account: '手作', items: [] }],
    }] }) };
  }
  import { QueryClient, useQuery } from '@tanstack/react-query';
  const clientCache = new QueryClient();
  const key = input => ['library', input];
  const checkPlan = new URLSearchParams(location.search).has('checkPlan');
  const planKey = ['summary', businessId];
  if (checkPlan) {
    trpc.growth.summary.useQuery = (_, options) => useQuery({
      ...options, queryKey: planKey, queryFn: async () => {
        const result = snapshot;
        window.readLog.push('plan:' + items.size);
        if (window.holdPlan) await new Promise(resolve => window.releasePlan = resolve);
        if (window.planFailure) {
          window.readLog.push('plan:503');
          throw Object.assign(Error('unavailable'), { meta: { response: { status: 503 } } });
        }
        if (window.otherWork) return { ...result, slots: result.slots.map(row =>
          row.workItemId ? { ...row, workItemId: 'other' } : row) };
        return result;
      },
    }, clientCache);
  }
  if (new URLSearchParams(location.search).has('race')) {
    window.readLog = [];
    window.created = [];
    window.workCount = () => items.size;
    trpc.opc.library.useQuery = (input, options) => useQuery({
      ...options, queryKey: key(input), queryFn: async () => {
        const rows = [...items.values()];
        window.readLog.push('request:' + rows.length);
        if (rows.length === 1 && location.search.includes('tab=topics') && !window.releaseList) {
          await new Promise(resolve => window.releaseList = resolve);
        }
        if (window.listFailure) throw Error('offline');
        if (window.denied) throw Error('FORBIDDEN');
        const owner = window.otherBrand ? 'other' : businessId;
        if (window.hidden) rows.forEach(row => row[window.hidden] = true);
        window.readLog.push('return:' + rows.length);
        return { businesses: [{ businessId: owner, accounts: [{ items: rows }] }] };
      },
    }, clientCache);
  }
  trpc.useUtils = () => ({
    opc: { library: { cancel: input => clientCache.cancelQueries({ queryKey: key(input), exact: true }) } },
    client: {
      opc: { businesses: { query: async () => brands } },
      growth: { summary: { query: async () => {
        if (window.readOffline) throw Error('offline');
        return snapshot;
      } } },
    },
    growth: { summary: checkPlan ? {
      invalidate: () => clientCache.invalidateQueries({ queryKey: planKey }),
      setData: (_, data) => clientCache.setQueryData(planKey, data),
    } : { invalidate: refresh, setData: refresh } },
  });
  const mutation = apply => ({ useMutation: () => ({ mutateAsync: async input => apply(input) }) });
  const starts = new Map();
  trpc.growth.startWork = mutation(input => {
    window.created?.push(input.requestId);
    if (starts.has(input.requestId)) return starts.get(input.requestId);
    const workItemId = crypto.randomUUID();
    items.set(workItemId, { title: input.title, workItemId, sourceAvailable: true, contentType: 'image_text', content: [] });
    snapshot = { ...snapshot, slots: snapshot.slots.map(row => row.id === input.slotId ?
      { ...row, title: input.title, revision: 2, state: 'taken', workItemId } : row),
      tries: snapshot.tries.map(t => t.targetSlotId === input.slotId ? { ...t, targetWorkItemId: workItemId } : t) };
    starts.set(input.requestId, { workItemId });
    window.readLog?.push('created:' + items.size);
    if (window.dropReceipt) {
      window.dropReceipt = false;
      throw Error('offline');
    }
    if (window.holdStart) return new Promise(resolve => window.finishStart = () => resolve({ workItemId }));
    return { workItemId };
  });
  trpc.growth.workCopy = { useQuery: ({ workItemId }) => ({ ...answer({ copy: copies.get(workItemId) ?? null }), refetch: async () => {} }) };
  trpc.growth.saveCopy = mutation(input => {
    const copy = { ...copies.get(input.workItemId), ...input, version: input.expectedVersion + 1, id: crypto.randomUUID() };
    copies.set(input.workItemId, copy);
    return copy;
  });
  trpc.opc.saveContentManual = mutation(input => {
    const text = { ...input, version: input.expectedVersion + 1, id: crypto.randomUUID(), sourceAvailable: true, contentAvailable: true };
    items.get(input.workItemId).content.push(text);
    return text;
  });
  trpc.growth.simulationReceipt = { useQuery: ({ publicationId }) => answer(receipts.get(publicationId)) };
  trpc.growth.simulatePublication = mutation(input => {
    const body = items.get(input.workItemId).content.at(-1), copy = copies.get(input.workItemId);
    if (input.contentVersionId !== body.id || input.copyVersionId !== copy.id || snapshot.publications.length) throw Error();
    const id = crypto.randomUUID();
    receipts.set(id, { contentVersion: body.version, copyVersion: copy.version });
    snapshot = { ...snapshot, publications: [{ ...input, id, revision: 3, state: 'published', simulated: true }] };
    return { publicationId: id };
  });
  trpc.growth.decideReview = mutation(input => {
    if (input.expectedPublicationRevision !== snapshot.publications[0].revision) throw Error('stale publication');
    const id = crypto.randomUUID();
    snapshot = { ...snapshot, tries: [{ ...input, id, state: input.decision, platform: 'instagram', revision: 1,
      sourceDeleted: false, targetWorkItemId: null, targetSlotId: input.target?.id ?? null }] };
    return { tryId: id };
  });
  trpc.growth.settleTry = mutation(input => {
    snapshot = { ...snapshot, tries: snapshot.tries.map(t => t.id === input.tryId ? { ...t, revision: 2, state: 'withdrawn' } : t) };
    return { tryId: input.tryId, revision: 2 };
  });
`;

let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(client);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });

it('uses the same five rail labels on a formal report and updates the coach only after goal confirmation', async () => {
  const { page, close, errors } = await openTab(browser, html, { width: 1440, summary });
  try {
    page.setDefaultTimeout(4000);
    await page.goto(ORIGIN + '/app/workspace?fourDirections');
    const rail = page.getByLabel('定位进度');
    const coach = page.getByLabel('定位教练');
    await ui(coach).toContainText('填写指引');
    await ui(coach).toContainText('确认首月目标后，看看第一个月怎么安排。');
    await ui(rail.locator('li')).toHaveText(['说说你的情况', '看能不能赚到钱、学谁', '定下账号怎么做', '看完整报告', '定稿']);
    await ui(rail).toContainText('4 / 5');
    await ui(rail.locator('[data-done=true]')).toHaveCount(4);
    await ui(rail.locator('[aria-current=step]')).toHaveText('定稿');
    await ui(page.locator('[data-phase=active] b').first()).toHaveText('第一个月');
    await page.getByRole('button', { name: '确认目标，预览计划' }).click();
    const plan = page.getByRole('dialog', { name: '第一个月测试计划' });
    await ui(plan).toBeVisible();
    expect(await plan.locator('li').evaluateAll(rows => rows.slice(0, 4).map(row => getComputedStyle(row).borderTopColor)))
      .toEqual(['rgb(246, 238, 219)', 'rgb(248, 232, 221)', 'rgb(246, 229, 231)', 'rgb(235, 231, 243)']);
    await plan.getByRole('button', { name: '关闭' }).click();
    await ui(coach).toContainText('目标已确认，看看第一个月怎么安排。');
    await page.reload();
    await ui(coach).toContainText('目标已确认，看看第一个月怎么安排。');
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

it.each([1440, 1280, 360])('keeps positioning through review and the next topic in the same workspace at %i', async width => {
  const { page, close, errors } = await openTab(browser, html, { width, summary });
  const url = ORIGIN + '/app/workspace';
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click({ timeout: 5000 });
  const overflow = () => page.locator('main').evaluate(node => node.scrollWidth - node.clientWidth);
  try {
    await page.goto(url);
    if (width >= 1280) await ui(page.getByRole('button', { name: '确认目标，预览计划' })).toBeInViewport({ ratio: 1 });
    await click('确认目标，预览计划');
    expect(await overflow()).toBe(0);
    const plan = page.getByRole('dialog', { name: '第一个月测试计划' });
    await ui(plan).toBeVisible();
    await ui(plan.getByRole('button', { name: '就按这个来' })).toBeInViewport({ ratio: 1 });
    expect(await plan.evaluate(e => e.scrollWidth - e.clientWidth)).toBe(0);
    if (width === 1440) {
      const stage = page.locator('[data-first-month]');
      await ui(page.getByLabel('定位教练')).toHaveCSS('width', '372px');
      await ui(page.locator('main')).toHaveCSS('padding', '0px');
      await ui(stage.locator('li').first()).toHaveCSS('padding', '11px 12px');
      await ui(stage.getByText('怎样算有结论').locator('..')).toHaveCSS('margin-top', '16px');
      await ui(stage.getByRole('button', { name: '就按这个来' })).toHaveCSS('height', '36px');
      const columns = await stage.locator('li').evaluateAll(nodes =>
        new Set(nodes.map(row => row.getBoundingClientRect().left)).size);
      expect(columns).toBe(4);
    }
    await click('就按这个来');
    await ui(page.getByRole('region', { name: 'AI 教练' })).toContainText(/这周要拿到 .+ 次播放，就做这 3 条/);
    await page.getByRole('list', { name: '阶段路线' }).getByRole('button').nth(2).click({ timeout: 5000 });
    await ui(page.getByText('还没到这个阶段')).toBeVisible();
    await ui(page.getByText('大概要做的事')).toBeVisible();
    await click('返回当前阶段');
    await ui(page.getByRole('region', { name: 'Instagram 四周播放' })).toContainText('第 4 周');
    await ui(page).toHaveURL(url);
    if (process.env.WORKSPACE_V3_SHOTS) {
      await page.screenshot({ path: process.env.WORKSPACE_V3_SHOTS + '/goal-canvas-' + width + '.png' });
    }
    expect(await overflow()).toBe(0);
    const shot = async (name: string) => {
      expect(await overflow()).toBe(0);
      if (process.env.WORKSPACE_V3_SHOTS) await page.screenshot({ path: process.env.WORKSPACE_V3_SHOTS + '/' + name + '-' + width + '.png' });
    };
    if (width === 1440) {
      await click('看整个月');
      const month = page.getByRole('dialog', { name: '四周计划' });
      const headings = month.locator('h4');
      await ui(headings).toHaveCount(4);
      const bottoms = await headings.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().bottom));
      expect(Math.max(...bottoms) - Math.min(...bottoms)).toBeLessThan(1);
      await ui(headings.first()).toHaveCSS('margin-bottom', '14px');
      await ui(month.locator('li').first()).toHaveCSS('padding', '11px 12px');
      await ui(month.getByText('怎样算有结论').locator('..')).toHaveCSS('margin-top', '16px');
      await month.getByRole('button', { name: '关闭', exact: true }).click();
    }
    await click('去定选题');
    await shot('topics');
    await page.getByLabel('定下选题').fill('杯子的三种做法');
    await click('就做这条');
    await page.getByRole('button', { name: '用这条' }).first().click({ timeout: 5000 });
    await page.getByLabel('简介', { exact: true }).fill('一个手作练习');
    await click('保存标题和简介');
    await page.getByLabel('正文', { exact: true }).fill('从一块陶泥到一只杯子。');
    await click('保存正文');
    await shot('writing');
    await click('下一步：模拟发布');
    await ui(page.locator('main')).toContainText('杯子的三种做法');
    await click('预览模拟发布');
    await shot('schedule');
    await click('确认模拟发布');
    await ui(page.locator('main')).toContainText('模拟回执 · 正文第 1 版 · 标题和简介第 1 版');
    await click('看复盘');
    await ui(page.locator('main')).toContainText('杯子的三种做法');
    await click('下一条就试它');
    await shot('review');
    await click('确认采纳');
    await click('打开下一条');
    await ui(page.getByText('上次复盘，这次试试')).toBeVisible();
    await ui(page.locator('main')).toContainText('《杯子的三种做法》');
    await click('就做这条');
    await ui(page.locator('main')).toContainText('观察指标');
    await page.getByLabel('标题', { exact: true }).fill('第二条的标题');
    await click('保存标题和简介');
    await page.getByLabel('正文', { exact: true }).fill('第二条正文');
    await click('保存正文');
    await ui(page.locator('main')).toContainText('正文已存为第 1 版');
    await click('查看来源复盘');
    await click('撤回采纳');
    await click('确认撤回');
    await ui(page.getByRole('dialog')).toContainText('已撤回');
    expect(new URL(page.url()).pathname).toBe('/app/workspace');
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 30000);

it('retries the temporary error and opens the current report after an earlier 404', async () => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  try {
    await page.addInitScript('window.failCurrentReport = true');
    await page.goto(ORIGIN + '/app/workspace');
    await ui(page.getByText(/暂时读不到定位/)).toBeVisible();
    await page.getByRole('button', { name: '重试', exact: true }).click({ timeout: 5000 });
    await ui(page.getByText(/正在读取定位/)).toBeVisible();
    await ui(page.getByText(/定位已不可用|重新做一份定位/)).toHaveCount(0);
    await page.evaluate('window.resolveRetry()');
    await ui(page.getByRole('button', { name: '确认目标，预览计划' })).toBeVisible();
    await ui(page.getByText(/暂时读不到定位/)).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

it.each(['YouTube · 主要发教程', 'YouTube（教程、访谈）', 'YouTube、X'])(
  'keeps the old single-platform plan for a previously published %s', async platform => {
    const { page, close, errors } = await openTab(browser, html, { summary });
    try {
      await page.goto(ORIGIN + '/app/workspace?longTopic&platformText=' + encodeURIComponent(platform));
      await ui(page.getByRole('heading', { name: 'YouTube · 第一个月' })).toBeVisible();
      await ui(page.getByLabel('X 四周展示目标')).toHaveCount(0);
      await page.getByRole('button', { name: '确认目标，预览计划' }).click();
      await ui(page.getByRole('dialog', { name: '第一个月测试计划' })).toContainText('12 条');
      expect(errors).toEqual([]);
    } finally { await close(); }
  });

it.each(['YouTube', 'YouTube，主要发教程', 'YouTube（' + '陶'.repeat(391) + '）'])('accepts a plan from a 400-character simulated topic, case %#', async platform => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click({ timeout: 4000 });
  try {
    await page.goto(ORIGIN + '/app/workspace?longTopic&platformText=' + encodeURIComponent(platform));
    await ui(page.locator('main')).not.toContainText(/练习|选择平台账号|新建 YouTube 账号|核对定稿资料/);
    await click('确认目标，预览计划');
    const plan = page.getByRole('dialog', { name: '第一个月测试计划' });
    await ui(plan).toContainText('YouTube');
    await ui(plan.getByText('12 条')).toBeVisible();
    const first = plan.locator('li').first();
    await ui(first.locator('strong')).toHaveAttribute('title', '陶艺'.repeat(60));
    await ui(first.locator('span')).toHaveAttribute('title', '陶艺'.repeat(40));
    await ui(first.locator('strong')).toHaveCSS('-webkit-line-clamp', '3');
    await ui(first.locator('span')).toHaveCSS('white-space', 'nowrap');
    await ui(first).toHaveCSS('border-top-color', 'rgb(246, 238, 219)');
    await ui(plan.locator('li').last()).toHaveCSS('border-top-color', 'rgb(238, 237, 234)');
    const footer = plan.locator('footer');
    await ui(footer).toHaveCSS('text-align', 'left');
    const rightGap = await footer.getByRole('button', { name: '我一周做不了 3 条' }).evaluate(b =>
      b.parentElement!.getBoundingClientRect().right - b.getBoundingClientRect().right);
    expect(Math.abs(rightGap)).toBeLessThan(1);
    await page.setViewportSize({ width: 375, height: 812 });
    const note = footer.locator('p').first();
    await ui(note).toContainText('不会改目标、扣积分、排期或发布。');
    expect(await note.evaluate(p => p.scrollHeight <= p.clientHeight)).toBe(true);
    await ui(note).toBeInViewport({ ratio: 1 });
    const name = note.locator('[title]');
    await ui(name).toHaveAttribute('title', '陶艺'.repeat(60));
    await ui(name).toHaveCSS('text-overflow', 'ellipsis');
    expect(await name.evaluate(n => n.scrollWidth > n.clientWidth)).toBe(true);
    await ui(footer.locator('button').first().locator('..')).toHaveCSS('justify-content', 'center');
    await ui(plan.getByRole('button', { name: '就按这个来' })).toBeInViewport({ ratio: 1 });
    expect(await plan.evaluate(e => e.scrollWidth - e.clientWidth)).toBe(0);
    await click('就按这个来');
    await ui(page.getByRole('button', { name: '去定选题', exact: true })).toBeVisible();
    const changes = await page.evaluate<{ slot: unknown }[]>('window.savedSlots');
    expect(changes).toHaveLength(12);
    expect(changes[0].slot).toMatchObject({
      title: '陶艺'.repeat(60), direction: '陶艺'.repeat(40), platforms: ['youtube'],
    });
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('does not infer YouTube from another primary platform mentioning it', async () => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  try {
    await page.goto(ORIGIN + '/app/workspace?longTopic&platformText=TikTok%20and%20YouTube');
    await ui(page.getByText('无法识别定稿中的平台，请核对定位。')).toBeVisible();
    await ui(page.getByRole('button', { name: '确认目标，预览计划' })).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('keeps the confirmed goal when dismissing, reopens by keyboard and retries exactly the original plan', async () => {
  const { page, close, errors } = await openTab(browser, html, { summary, width: 1280 });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const trigger = button('看第一个月怎么安排');
  const dialog = page.getByRole('dialog', { name: '第一个月测试计划' });
  const requests = () => page.evaluate('window.planRequests || []');
  try {
    await page.goto(ORIGIN + '/app/workspace');
    await button('确认目标，预览计划').click();
    const backdrop = () => page.locator('body > div[data-state=open]:not([role])').click({ position: { x: 10, y: 10 } });
    const cancel = async () => {
      await button('我一周做不了 3 条').click();
      await ui(button('按这个改')).toBeDisabled();
      await button('返回').click();
      await ui(button('我一周做不了 3 条')).toBeFocused();
      await button('关闭').click();
    };
    const cross = () => button('关闭').click();
    const escape = () => page.keyboard.press('Escape');
    for (const dismiss of [cancel, cross, escape, backdrop]) {
      await ui(dialog).toBeVisible();
      await ui(dialog.getByRole('heading', { name: '第一个月测试计划' })).toBeFocused();
      await dismiss();
      await ui(dialog, dismiss.name).toHaveCount(0);
      await ui(trigger).toBeFocused();
      expect(await requests()).toEqual([]);
      await page.keyboard.press('Enter');
    }
    await ui(dialog).toBeVisible();
    await button('我一周做不了 3 条').click();
    await page.reload();
    await ui(trigger).toBeVisible();
    await ui(dialog).toBeHidden();
    await ui(page.getByText('首月目标已确认，计划还未采用。')).toBeVisible();
    await trigger.click();
    await page.evaluate('window.readOffline = true');
    await button('就按这个来').click();
    await ui(dialog.getByRole('alert')).toContainText('目标已保留');
    expect(await requests()).toEqual([]);
    await page.evaluate('window.readOffline = false; window.pausePlan = true');
    await button('重试原计划').dblclick();
    await ui(button('保存中…')).toBeDisabled();
    await ui(button('我一周做不了 3 条')).toBeDisabled();
    await page.keyboard.press('Escape');
    await backdrop();
    await ui(dialog).toBeVisible();
    await page.evaluate('window.finishSaving()');
    await ui(dialog.getByRole('alert')).toContainText('目标已保留');
    await button('重试原计划').press('Enter');
    await ui(button('去定选题')).toBeVisible();
    const attempts = await requests() as unknown[];
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toEqual(attempts[1]);
    expect(await page.evaluate('window.savedSlots')).toHaveLength(12);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 30000);

it('reads back the saved month without a second write after the adoption response was lost', async () => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await page.goto(ORIGIN + '/app/workspace');
    await button('确认目标，预览计划').click();
    await page.evaluate('window.loseResponse = true');
    await button('就按这个来').click();
    await ui(page.getByRole('dialog').getByRole('alert')).toContainText('计划结果未确认');
    await page.evaluate('window.readOffline = false');
    await button('重试原计划').click();
    await ui(button('去定选题')).toBeVisible();
    expect(await page.evaluate('window.planRequests')).toHaveLength(1);
    expect(await page.evaluate('window.savedSlots')).toHaveLength(12);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it.each([3,4,5,6])('keeps %i directions consistent through adoption', async count => {
  for (const [i, name] of ['每周 1 条','每周 2 条','周六、周日各 1 条'].entries()) {
    const width = [375,1280,1440][i]!;
    const { page, close, errors } = await openTab(browser, html, { width, summary });
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click({ timeout: 4000 });
    const shot = async (state: string) => {
      if (process.env.WORKSPACE_V3_SHOTS) await page.screenshot({path: process.env.WORKSPACE_V3_SHOTS + '/' + [count,width,state].join('-') + '.png'});
    };
    try {
      await page.goto(ORIGIN + '/app/workspace?directions=' + count);
      await click('确认目标，预览计划');
      await click('我一周做不了 3 条');
      const dialog = page.getByRole('dialog');
      const option = dialog.locator('label').filter({hasText: name});
      await option.getByRole('radio').check();
      const dates = await option.getByRole('img').evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label')));
      await shot('options');
      await click('按这个改');
      await ui(dialog).toContainText('还没保存');
      await ui(dialog.locator('li')).toHaveCount(dates.length);
      const headings = await dialog.locator('h4').allTextContents();
      await shot('preview');
      expect(await page.evaluate('window.planRequests')).toBeUndefined();
      await click('就按这个来');
      await click('看整个月');
      const saved = await page.evaluate<{slot:{plannedOn:string;direction:string|null}}[]>('window.savedSlots');
      expect(saved.map(({slot}) => Number(slot.plannedOn.slice(5,7)) + ' 月 ' + Number(slot.plannedOn.slice(8)) + ' 日，' +
        (slot.direction ? '方向：' + slot.direction : '等数据定方向'))).toEqual(dates);
      expect(await dialog.locator('h4').allTextContents()).toEqual(headings);
      await shot('saved');
      expect(errors).toEqual([]);
    } finally { await close(); }
  }
}, 40000);

it.each([667,812])('resets scroll when switching plan pages on 375x%i', async height => {
  const { page, close, errors } = await openTab(browser, html, {width:375, height, summary});
  const dialog = page.getByRole('dialog');
  const body = dialog.locator(':scope > div').filter({has:page.locator('p')}).first();
  const click = (name:string) => page.getByRole('button',{name,exact:true}).click();
  const bottom = async () => {
    expect(await body.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop; })).toBeGreaterThan(0);
  };
  const top = async (state:string) => {
    await ui.poll(() => body.evaluate(el => el.scrollTop),{timeout:1000}).toBe(0);
    if (process.env.WORKSPACE_V3_SHOTS) await page.screenshot({path: process.env.WORKSPACE_V3_SHOTS + '/' + height + '-' + state + '.png'});
  };
  try {
    page.setDefaultTimeout(4000);
    await page.goto(ORIGIN + '/app/workspace?directions=5');
    await click('确认目标，预览计划');
    await bottom();
    await click('我一周做不了 3 条');
    await top('options');
    await bottom();
    await click('返回');
    await top('back');
    await click('我一周做不了 3 条');
    await dialog.getByRole('radio',{name:/每周 4 条/}).check();
    await bottom();
    await click('按这个改');
    await top('applied');
    await ui(dialog.getByText(/已改成每周 4 条，还没保存/)).toBeInViewport({ratio:1});
    expect(errors).toEqual([]);
  } finally { await close(); }
},15000);

it('keeps an uncertain weekly plan locked across midnight', async () => {
  const {page,close} = await openTab(browser, html, {summary,width:375});
  const button = (name:string) => page.getByRole('button',{name,exact:true});
  try {
    page.setDefaultTimeout(3000);
    await page.goto(ORIGIN + '/app/workspace?directions=6');
    await button('确认目标，预览计划').click();
    await button('我一周做不了 3 条').click();
    await page.getByRole('radio',{name:/每周 1 条/}).check();
    await button('按这个改').click();
    const rows = page.getByRole('dialog').locator('li');
    const before = await rows.allTextContents();
    await page.evaluate('window.pausePlan=true');
    await button('就按这个来').click();
    await ui(button('保存中…')).toBeVisible();
    await page.evaluate('window.finishSaving()');
    await ui(button('重试原计划')).toBeVisible();
    await page.evaluate('window.nextDay()');
    await ui(button('我一周做不了 3 条')).toBeDisabled({timeout:1000});
    expect(await rows.allTextContents()).toEqual(before);
    await button('重试原计划').click();
    await ui(button('去定选题')).toBeVisible();
    const commands = await page.evaluate<unknown[]>('window.planRequests');
    expect(commands).toEqual([commands[0],commands[0]]);
  } finally { await close(); }
});

it('carries the six report topics into individually actionable slots after reload', async () => {
  const { page, close, errors } = await openTab(browser, html, { width: 1440, summary });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    page.setDefaultTimeout(4000);
    await page.goto(ORIGIN + '/app/workspace?sixTopics');
    await ui(button('查看首月目标和计划')).toHaveCount(0);
    await button('确认目标，预览计划').click();
    const dialog = page.getByRole('dialog');
    const titles = ['一只杯子怎么做', '拉坯要用哪种刀', '透明釉怎么调', '怎样接稳杯把', '修坯刀怎么磨', '釉面为什么开裂'];
    await ui(dialog.locator('li strong[title]')).toHaveText(titles);
    await ui(dialog.getByText('等前两周的数据定方向')).toHaveCount(6);
    await button('就按这个来').click();
    await ui(button('去定选题')).toBeVisible();
    expect(await page.evaluate('window.planRequests.length')).toBe(1);
    const directory = ORIGIN + '/app/workspace?business=' + id + '&platform=all&tab=topics';
    for (const [i, name] of titles.entries()) {
      await page.goto(directory);
      await page.getByRole('button', { name: /^定了没做\s*6$/ }).click();
      const card = page.getByRole('article').filter({ has: button(name) });
      await ui(card).toContainText('验证「试验 ' + (i + 1) + '」');
      await card.getByRole('button', { name: '开始做' }).click();
      await ui(page.getByLabel('定下选题')).toHaveValue(name);
      await ui(button('就做这条')).toBeEnabled();
      await ui(page.getByText('可以验证「试验 ' + (i + 1) + '」')).toBeVisible();
      await button('就做这条').click();
      await ui(page.getByRole('button', { name: '用这条' }).first()).toBeVisible();
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 30000);

it.each(['shortNames', 'firstOnly', 'latePlan', 'directions=1', 'directions=3'])(
  'keeps trial evidence consistent between the plan, directory and chosen topic for %s', async mode => {
    const { page, close, errors } = await openTab(browser, html, { summary });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const supplied = !mode.startsWith('directions');
    try {
      page.setDefaultTimeout(4000);
      await page.goto(ORIGIN + '/app/workspace?' + (supplied ? 'sixTopics&' : '') + mode);
      await ui(button('查看首月目标和计划')).toHaveCount(0);
      await button('确认目标，预览计划').click();
      const dialog = page.getByRole('dialog');
      await ui(dialog.locator('li strong[title]').first()).toHaveText('一只杯子怎么做');
      if (mode === 'shortNames' || mode === 'firstOnly') {
        await ui(dialog.getByText('报告未标方向，按顺序安排')).toHaveCount(mode === 'shortNames' ? 6 : 1);
      }
      const title = supplied ? '一只杯子怎么做' : '手作 · 最容易在哪一步出错？';
      const reason = supplied ? '试验 1' : '换个例子能否再有回应';
      await button('就按这个来').click();
      await ui(button('去定选题')).toBeVisible();
      if (!supplied) {
        await button('看整个月').click();
        await ui(dialog.locator('li').filter({ hasText: title })).toContainText(reason);
        await dialog.getByRole('button', { name: '关闭', exact: true }).click();
      }
      await page.goto(ORIGIN + '/app/workspace?business=' + id + '&platform=all&tab=topics&' + mode);
      await page.getByRole('button', { name: /^定了没做/ }).click();
      const card = page.getByRole('article').filter({ has: button(title) });
      await ui(card).toContainText('验证「' + reason + '」');
      await card.getByRole('button', { name: '开始做' }).click();
      await ui(page.getByText('可以验证「' + reason + '」')).toBeVisible();
      if (supplied) {
        await ui(page.getByText('陶艺爱好者', { exact: true })).toBeVisible();
        await ui(page.getByText('收藏数', { exact: true })).toBeVisible();
        if (mode === 'firstOnly') {
          // A different real pillar must still block an accidental title match.
          await page.getByLabel('定下选题').fill('拉坯要用哪种刀');
          await ui(page.getByText(/可以验证「试验/)).toHaveCount(0);
          await ui(page.getByText('收藏数', { exact: true })).toHaveCount(0);
        }
      }
      expect(errors).toEqual([]);
    } finally { await close(); }
  }, 20000);

it.each([1440, 1280])('opens six consecutive works despite the previous directory response at %i', async width => {
  const { page, close, errors } = await openTab(browser, html, { width, summary });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const topics = page.getByRole('navigation', { name: '账号页面' }).getByText('选题', { exact: true });
  try {
    page.setDefaultTimeout(5000);
    await page.goto(ORIGIN + '/app/workspace?sixTopics&race');
    await ui(button('查看首月目标和计划')).toHaveCount(0);
    await button('确认目标，预览计划').click();
    const titles = await page.getByRole('dialog').locator('li strong[title]').allTextContents();
    expect(titles).toHaveLength(6);
    await button('就按这个来').click();
    await ui(button('去定选题')).toBeVisible();
    for (const [i, title] of titles.entries()) {
      await topics.click();
      if (i === 1) await page.waitForFunction('!!window.releaseList');
      await page.getByRole('button', { name: /^定了没做/ }).click();
      const card = page.getByRole('article').filter({ has: button(title) });
      await card.getByRole('button', { name: '开始做' }).click();
      if (i === 2) await page.evaluate('window.listFailure = true');
      if (i === 3) await page.evaluate('window.dropReceipt = true');
      await button('就做这条').evaluate((el: HTMLButtonElement) => { el.click(); el.click(); });
      if (i === 3) {
        await ui(page.getByText(/还没确认创建结果/)).toBeVisible();
        await button('就做这条').click();
      }
      await ui(page).toHaveURL(/tab=works/);
      if (i === 1) {
        await page.evaluate('window.releaseList()');
        await page.waitForFunction("window.readLog.filter(x => x === 'return:1').length === 2");
      }
      if (i === 2) {
        await ui(page.getByText(/无法读取作品/)).toBeVisible();
        await page.evaluate('window.listFailure = false');
        await button('重新读取').click();
      }
      await ui(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
      await ui(button('作品卡')).toBeVisible();
      expect(await page.evaluate('window.workCount()')).toBe(i + 1);
      if (process.env.WORKSPACE_V3_SHOTS) {
        await page.screenshot({ path: process.env.WORKSPACE_V3_SHOTS + '/work-' + width + '-' + (i + 1) + '.png' });
      }
    }
    const calls = await page.evaluate<string[]>('window.created');
    expect(calls).toHaveLength(7);
    expect(calls[3]).toEqual(calls[4]);
    expect(new Set(calls).size).toBe(6);
    expect(errors).toEqual([]);
  } finally {
    if (process.env.WORKSPACE_V3_SHOTS) console.log(width, await page.evaluate('window.readLog'));
    await close();
  }
}, 30000);

it.each(['otherBrand', 'archived', 'deleted', 'denied', 'leave'])(
  'does not open an inaccessible or abandoned work after creation: %s', async mode => {
    const { page, close, errors } = await openTab(browser, html, { summary });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    try {
      page.setDefaultTimeout(5000);
      await page.goto(ORIGIN + '/app/workspace?sixTopics&race');
      await ui(button('查看首月目标和计划')).toHaveCount(0);
      await button('确认目标，预览计划').click();
      await button('就按这个来').click();
      await button('去定选题').click();
      await page.evaluate(value => {
        Object.assign(window, { holdStart: value === 'leave', denied: value === 'denied',
          otherBrand: value === 'otherBrand', hidden: ['deleted', 'archived'].includes(value) ? value : '' });
      }, mode);
      await button('就做这条').click();
      if (mode === 'leave') {
        await page.waitForFunction('!!window.finishStart');
        await button('返回选题目录').click();
        await page.evaluate('window.finishStart()');
        await ui(page.getByRole('button', { name: /^定了没做\s*5$/ })).toBeVisible();
        await ui(page).toHaveURL(/tab=topics/);
      } else {
        await ui(page.getByText(mode === 'denied' ? /无法读取作品/ : /作品暂不可用/)).toBeVisible();
      }
      await ui(button('作品卡')).toHaveCount(0);
      expect(await page.evaluate('window.created.length')).toBe(1);
      expect(errors).toEqual([]);
    } finally { await close(); }
  }, 15000,
);

it.each(['slow', 'unavailable', 'otherWork', 'leave'])('only reads back a confirmed work when the plan is %s', async mode => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    page.setDefaultTimeout(5000);
    await page.goto(ORIGIN + '/app/workspace?sixTopics&race&checkPlan');
    await ui(button('查看首月目标和计划')).toHaveCount(0);
    await button('确认目标，预览计划').click();
    await button('就按这个来').click();
    await button('去定选题').click();
    if (mode === 'otherWork') await page.evaluate('window.otherWork = true');
    else if (mode === 'unavailable') await page.evaluate('window.planFailure = true');
    else await page.evaluate('window.holdPlan = true');
    await button('就做这条').click();
    if (mode === 'otherWork') {
      await ui(page.getByText(/计划已变化。请刷新后重新选择/)).toBeVisible();
    } else if (mode === 'slow' || mode === 'leave') {
      await page.waitForFunction('!!window.releasePlan');
      await ui(page.getByText('正在读取作品…', { exact: true })).toBeVisible();
      if (mode === 'leave') await button('返回选题目录').click();
      await page.evaluate('window.holdPlan = false; window.releasePlan()');
      if (mode === 'leave') await ui(page.getByRole('button', { name: /^定了没做\s*5$/ })).toBeVisible();
    } else {
      const notice = page.getByRole('alert').filter({ hasText: '计划暂时未能更新' });
      await ui(notice).toBeVisible();
      await ui(page).toHaveURL(/tab=topics/);
      await ui(button('就做这条')).toHaveCount(0);
      const retry = notice.getByRole('button', { name: '重试' });
      await retry.click();
      await page.waitForFunction("window.readLog.filter(v => v === 'plan:503').length >= 2");
      await ui(notice).toBeVisible();
      await page.evaluate('window.planFailure = false');
      await retry.click();
    }
    if (mode === 'otherWork' || mode === 'leave') {
      await ui(page).toHaveURL(/tab=topics/);
      await ui(button('作品卡')).toHaveCount(0);
    } else {
      await ui(page.getByRole('textbox', { name: '标题', exact: true })).toBeEditable();
      await ui(page.getByRole('heading', { name: '一只杯子怎么做', exact: true })).toBeVisible();
    }
    expect(await page.evaluate('window.created.length')).toBe(1);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('saves separate targets and a shared plan for Instagram and X', async () => {
  const { page, close, errors } = await openTab(browser, html, { summary, width: 1280 });
  try {
    await page.goto(ORIGIN + '/app/workspace?longTopic&platformText=' + encodeURIComponent('Instagram、X'));
    const submit = page.getByRole('button', { name: '确认目标，预览计划' });
    await page.getByLabel('X 四周展示目标').fill('17');
    await ui(submit).toBeDisabled();
    await page.getByLabel('X 四周展示目标').fill('2500');
    await ui(page.getByLabel('Instagram 四周播放目标')).toHaveValue('6000');
    await submit.click();
    const plan = page.getByRole('dialog', { name: '第一个月测试计划' });
    await ui(plan).toContainText('Instagram、X');
    const goals = await page.evaluate<{weeks:number[]; platform:string}[]>('JSON.parse(sessionStorage.testGoal).goals');
    expect(goals.map(g => [g.platform, g.weeks.reduce((a,b) => a+b)])).toEqual([['instagram',6000],['x',2500]]);
    await plan.getByRole('button', { name: '就按这个来' }).click();
    await ui(page.getByRole('button', { name: '去定选题', exact: true })).toBeVisible();
    const changes = await page.evaluate<{ slot: {platforms:string[]} }[]>('window.savedSlots');
    expect(changes).toHaveLength(12);
    for (const row of changes) expect(row.slot.platforms).toEqual(['instagram','x']);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);
