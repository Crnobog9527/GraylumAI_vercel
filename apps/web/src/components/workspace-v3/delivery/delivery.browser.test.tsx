/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as browserExpect, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

const id = (n: number) => '60000000-0000-4000-8000-' + String(n).padStart(12, '0');
const businessId = id(1);
const brand = { id: businessId, name: '手作', asOf: '2026-12-26', works: [],
  platforms: [{ platform: 'instagram', name: '手作', handle: null, fans: 55, weekNewFans: null, readOn: null }] };
const fixture = `
  const log = window.deliveryLog = [];
  const businessId = '${businessId}';
  const workItemId = '${id(2)}';
  const item = { workItemId, sourceAvailable: true, contentType: 'video', archived: false, deleted: false, content: [
    { id: '${id(3)}', kind: 'script', version: 3, status: 'final', body: '已存的正文', contentAvailable: true, sourceAvailable: true }
  ] };
  const readSummary = trpc.growth.summary.useQuery;
  const args = new URLSearchParams(location.search);
  if (args.has('expired')) trpc.user.getEntitlements.useQuery = () => answer({ level: 'free' });
  const reviewing = args.get('tab') === 'review' || args.has('receipt');
  const attempt = { id: '${id(8)}', publicationId: '${id(6)}', targetSlotId: '${id(7)}', revision: 4,
    platform: 'instagram', state: 'accepted', variable: 'opening', change: '先给观众看结果', metric: 'views', sourceDeleted: false };
  const platforms = args.has('multi') ? ['instagram', 'tiktok'] : args.has('wrongKind') ? ['youtube'] : ['instagram'];
  if (args.has('wrongKind')) {
    item.contentType = 'image_text';
    item.content[0].kind = 'brief';
  }
  let tries = args.has('accepted') ? [attempt] : [];
  let refresh;
  trpc.growth.summary.useQuery = input => {
    const [, setVersion] = useSummaryState(0);
    refresh = () => setVersion(v => v + 1);
    return answer({ ...readSummary(input).data, asOf: '2026-12-26T12:00:00Z', tries,
      publications: reviewing ? platforms.map(platform => ({
        id: platform === 'tiktok' ? '${id(9)}' : '${id(6)}', workItemId, platform, state: 'published', simulated: true
      })) : [],
      slots: [
        { id: '${id(7)}', workItemId: null, revision: 1, title: '周日手作', state: 'open', plannedOn: '2026-12-27', platforms: ['instagram'] },
        { id: '${id(5)}', workItemId, revision: 1, title: '周末手作', state: 'taken', plannedOn: '2026-12-26', platforms },
      ]
    });
  };
  trpc.opc.library = { useQuery: () => answer({ businesses: [{ businessId, accounts: [{ items: [item] }] }] }) };
  trpc.growth.workCopy = { useQuery: () => answer({ copy: {
    id: '${id(4)}', title: '一起来做手工', description: '', version: 2,
  } }) };
  trpc.growth.simulatePublication = { useMutation: () => ({ mutateAsync: async cmd => {
    log.push(cmd);
    if (args.has('commit')) {
      const state = cmd.result?.kind || cmd.decision;
      tries = [{ ...attempt, state }];
    }
    throw new Error('response lost');
  } }) };
  trpc.growth.decideReview = trpc.growth.simulatePublication;
  trpc.growth.settleTry = trpc.growth.simulatePublication;
  trpc.growth.simulationReceipt = { useQuery: input => {
    if (input.businessId === businessId && input.publicationId === '${id(9)}') return answer({ contentVersion: 4, copyVersion: 3 });
    if (input.businessId !== businessId || input.publicationId !== '${id(6)}') throw Error('wrong receipt');
    return args.has('missing') ? { isError: true } : answer({ contentVersion: 2, copyVersion: 1 });
  } };
  trpc.useUtils = () => ({ growth: { summary: { invalidate: async () => { log.push('check'); refresh(); } } } });
`;

let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(fixture);
  browser = await chromium.launch({ headless: true });
}, 60000);
afterAll(async () => { await browser?.close(); });

it('reviews the selected date and rechecks then reuses the identical simulation after a lost response', async () => {
  const { page, errors, close } = await openTab(browser, html, { width: 340, height: 780, summary: { source: 'live', brands: [brand] } });
  try {
    page.setDefaultTimeout(5000);
    await page.goto(ORIGIN + '/app/workspace?business=' + businessId + '&tab=schedule&platform=all');
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
    await click('下一个月');
    await browserExpect(page.getByRole('heading', { name: '2027年1月' })).toBeVisible();
    await click('今天');
    await click('周');
    await click('2026-12-26 · Instagram · 周末手作 · 计划');
    await browserExpect(page.getByText('已存的正文')).toBeVisible();
    await click('预览模拟发布');
    await browserExpect(page.getByText(/视频.*未附成片/)).toBeVisible();
    await click('取消');
    const read = () => page.evaluate(() => (window as unknown as { deliveryLog: unknown[] }).deliveryLog);
    expect(await read()).toEqual([]);
    await click('预览模拟发布');
    await click('确认模拟发布');
    await click('重试同一次模拟');
    await browserExpect(page.getByRole('button', { name: '重试同一次模拟' })).toBeVisible();
    const log = await read();
    expect(log[0]).toMatchObject({ businessId, workItemId: id(2), contentVersionId: id(3), copyVersionId: id(4),
      slotId: id(5), platform: 'instagram', requestId: expect.any(String) });
    expect(log).toEqual([log[0], 'check', log[0], 'check']);
    expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.goto(ORIGIN + '/app/workspace?business=' + businessId + '&tab=review&platform=all');
    await click('预览下一条');
    await click('确认采纳');
    await click('重试同一决定');
    await browserExpect(page.getByRole('button', { name: '重试同一决定' })).toBeVisible();
    const decisions = await read();
    expect(decisions[0]).toMatchObject({ publicationId: id(6), target: { kind: 'slot', id: id(7) },
      decision: 'accepted', basis: { watchedVideo: false, comparedPosts: 0, facts: [] } });
    expect(decisions).toEqual([decisions[0], 'check', decisions[0], 'check']);
    expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60000);

it('reopens the exact receipt in schedule and review and retries withdrawal without a second decision', async () => {
  const { page, errors, close } = await openTab(browser, html, { width: 360, height: 780, summary: { source: 'live', brands: [brand] } });
  try {
    const base = ORIGIN + '/app/workspace?business=' + businessId + '&platform=all&slot=' + id(5) + '&tab=';
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click({ timeout: 4000 });
    const main = page.getByRole('main');
    await page.goto(base + 'schedule&receipt');
    await browserExpect(main).toContainText('正文第 2 版 · 标题和简介第 1 版');
    await browserExpect(main).not.toContainText('正文第 3 版');
    await page.goto(base + 'schedule&receipt&missing');
    await browserExpect(main).toContainText('暂时无法核对原稿版本');
    await browserExpect(page.getByRole('button', { name: '预览模拟发布' })).toHaveCount(0);
    await page.goto(base + 'review&accepted');
    await browserExpect(main).toContainText('Instagram · 阶段复盘');
    await browserExpect(main).toContainText('正文第 2 版 · 标题和简介第 1 版');
    await browserExpect(main).toContainText('Instagram · 周末手作');
    for (const text of ['从这条看出来的', '用到下一条', '怎么做', '依据', '练习建议，没有真实数据，也没有观看成片', '看哪个数', '观察播放量'])
      await browserExpect(main).toContainText(text);
    await browserExpect(main).toContainText('周日手作');
    await click('撤回采纳');
    await click('取消');
    const read = () => page.evaluate(() => (window as unknown as { deliveryLog: unknown[] }).deliveryLog);
    expect(await read()).toEqual([]);
    await click('撤回采纳');
    await click('确认撤回');
    await click('重试同一次撤回');
    await browserExpect(page.getByRole('button', { name: '重试同一次撤回' })).toBeVisible();
    const log = await read();
    expect(log[0]).toEqual({ businessId, tryId: id(8), expectedRevision: 4, result: { kind: 'withdrawn' }, requestId: expect.any(String) });
    expect(log).toEqual([log[0], 'check', log[0], 'check']);
    expect(await main.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60000);

it('uses the refreshed decision after lost replies, including withdraw then reject without reusing the old acceptance', async () => {
  const { page, errors, close } = await openTab(browser, html, { summary: { source: 'live', brands: [brand] } });
  try {
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click({ timeout: 4000 });
    await page.goto(ORIGIN + '/app/workspace?business=' + businessId + '&tab=review&platform=all&commit');
    await click('预览下一条');
    await click('确认采纳');
    await click('撤回采纳');
    await click('确认撤回');
    await browserExpect(page.getByRole('main')).toContainText('已撤回');
    await browserExpect(page.getByRole('button', { name: '打开下一条' })).toHaveCount(0);
    await click('不采纳');
    await browserExpect(page.getByRole('main')).toContainText('没有采纳');
    const log = await page.evaluate(() => (window as unknown as { deliveryLog: unknown[] }).deliveryLog);
    expect(log).toMatchObject([
      { decision: 'accepted', target: { id: id(7) } }, 'check', { result: { kind: 'withdrawn' } }, 'check',
      { decision: 'rejected', target: null }, 'check',
    ]);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 30000);

it('keeps the exact platform across schedule and review and blocks a YouTube image post', async () => {
  const platforms = ['instagram', 'tiktok', 'youtube'].map(platform => ({ ...brand.platforms[0], platform }));
  const summary = { source: 'live', brands: [{ ...brand, platforms }] };
  const { page, errors, close } = await openTab(browser, html, { summary });
  try {
    const base = ORIGIN + '/app/workspace?business=' + businessId + '&tab=schedule&platform=all&slot=' + id(5);
    const main = page.getByRole('main');
    const click = (name: string) => main.getByRole('button', { name, exact: true }).click({ timeout: 4000 });
    await page.goto(base + '&multi&receipt');
    await click('TikTok');
    await browserExpect(main).toContainText('正文第 4 版 · 标题和简介第 3 版');
    await click('看复盘');
    await browserExpect(main).toContainText('TikTok · 阶段复盘');
    await browserExpect(main).toContainText('正文第 4 版 · 标题和简介第 3 版');
    await browserExpect(main).toContainText('当前平台没有可用的下一条安排');
    await browserExpect(main).not.toContainText('Instagram');
    await page.goto(base + '&wrongKind');
    await browserExpect(main).toContainText('YouTube 需要视频作品');
    await browserExpect(main.getByRole('button', { name: '预览模拟发布' })).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 30000);

it('shows previous receipts and accepted advice without offering any new writes after membership expires', async () => {
  const { page, errors, close } = await openTab(browser, html, { summary: { source: 'live', brands: [brand] } });
  try {
    const base = ORIGIN + '/app/workspace?business=' + businessId + '&expired&platform=all&slot=' + id(5) + '&tab=';
    const main = page.getByRole('main');
    const writes = main.getByRole('button', { name: /就做这条|模拟发布|编辑|撤回|采纳|预览下一条/ });
    await page.goto(base + 'schedule');
    await browserExpect(main).toContainText('尚未发布');
    await browserExpect(writes).toHaveCount(0);
    await main.getByRole('button', { name: '2026-12-27 · Instagram · 周日手作 · 计划' }).click({ timeout: 4000 });
    await browserExpect(main).toContainText('尚未开始');
    await browserExpect(writes).toHaveCount(0);
    await page.goto(base + 'schedule&receipt&accepted');
    await browserExpect(main).toContainText('正文第 2 版 · 标题和简介第 1 版');
    await main.getByRole('button', { name: '看复盘' }).click({ timeout: 4000 });
    await browserExpect(main).toContainText('先给观众看结果');
    await browserExpect(main).toContainText('已采纳 · 待验证');
    await browserExpect(writes).toHaveCount(0);
    await page.goto(base + 'review');
    await browserExpect(main).toContainText('订阅后可以为下一条采纳建议');
    await browserExpect(writes).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 30000);
