/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { writeFileSync } from 'node:fs';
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
  const youtube = args.has('youtube');
  const scenario = args.get('scenario');
  const channel = scenario === 'x' ? 'x' : 'instagram';
  let extra = false, revision = 1;
  let offered, persisted, renewed = false, dataUpdatedAt = 1;
  trpc.growth.reviewResults = { useQuery: ({ publicationIds }) => {
    if (!scenario) return answer(null);
    const refetch = async () => {
      log.push('refetch');
      if (args.has('again') && tries[0]?.state === 'withdrawn') {
        if (args.has('delayAdvice')) await new Promise(resolve => setTimeout(resolve, 1500));
        renewed = true;
      }
      if (!args.has('readFail') && (!args.has('offline') || persisted)) dataUpdatedAt++;
      refresh();
    };
    if ((args.has('readFail') || args.has('offline') && !persisted) && log.includes('refetch'))
      return { dataUpdatedAt, data:undefined, isFetchedAfterMount:true, isError:true, refetch };
    const both = extra && publicationIds.length === 2 && publicationIds.includes('${id(30)}');
    if (!publicationIds.includes('${id(6)}') || (!both && publicationIds.length !== 1)) throw Error('Wrong publication');
    window.reviewIds = publicationIds;
    const absent = scenario === 'absent', last = scenario === 'last';
    const single = scenario === 'one', missing = scenario === 'missing', x = scenario === 'x';
    const original = { id: '${id(6)}', revision: scenario === 'stale' ? 2 : 1, platform: channel, manual: false,
      reach: absent ? null : last ? 120 : 1077, comments: absent ? null : 3,
      shares: missing || absent ? null : 3, interactions: missing || absent ? null : 56,
      rate: missing || absent ? null : 56 / (last ? 120 : 1077), includesSaves: !x, day7: absent ? null : last ? 100 : 970,
      samples: absent ? 0 : single ? 1 : 6,
      place: single || absent ? null : last ? 6 : 1, suggestion: 'opening',
      attempt: single ? null : { variable: 'opening', metric: x ? 'impressions' : last ? 'comments' : 'views', adopted: 2 } };
    if (args.has('advice')) {
      original.digest = (renewed ? 'b' : 'a').repeat(64);
      if (args.has('wait')) Object.assign(original, { day7: null, samples: 0, place: null });
      original.advice = [
        args.has('wait') ? { key:'wait', variable:null, reason:'还不到 7 天，数据稳定后再判断', facts:[] }
          : { key:'format-0', variable:'format', reason:'第七天的数据低于平时，可以先试', change:'改用前后对比来说明做法',
              metric:'views', hint:true, facts:[{name:'engage_rate',value:0.02,median:0.05,count:5,source:'computed'}] },
        { key:'length-0', variable:'length', change:'缩短铺垫，把重点往前放', metric:'views', reason:'只是猜想', facts:[] }
      ];
    }
    if (args.has('direction')) {
      original.directionSlot = '${id(7)}';
      original.advice.unshift({ key:'direction-0', variable:'direction', change:'按计划换方向，先不改拍法',
        metric:'views', reason:'下一条还在试方向', facts:[] });
    }
    if (args.has('exhausted')) original.advice = [{ key:'wait', variable:null, reason:'能试的几处都试过了，可以和教练商量换个方向', facts:[] }];
    if (args.has('same')) Object.assign(original.advice[0], { key:'direction-1', change:'按计划换一个例子，先不改拍法' });
    if (args.has('advice') && args.has('race')) original.advice.push({
      key:'ending-0', variable:'ending', change:'结尾只问一个问题，让人愿意留言', metric:'comments', reason:'评论少', facts:[]
    });
    offered = original.advice;
    if (persisted) original.saved = persisted;
    const latest = { ...original, id: '${id(30)}', revision: 1, reach: 246, comments: 1, shares: 0,
      interactions: 12, rate: 12 / 246, day7: null, place: null, attempt: null };
    return { dataUpdatedAt, refetch, ...answer(both ? [latest, original] : [original]) };
  } };
  const alternate = args.has('race') ? { ...item, workItemId: '${id(12)}', title: '第三件作品',
    content: [{ ...item.content[0], id: '${id(13)}' }] } : null;
  const nextWork = args.has('nextWork') ? { ...item, workItemId: '${id(11)}', title: '第二件作品' } : null;
  if (args.has('renamed')) item.title = '新作品名';
  if (args.has('expired')) trpc.user.getEntitlements.useQuery = () => answer({ level: 'free' });
  const reviewing = args.get('tab') === 'review' || args.has('receipt');
  const attempt = { id: '${id(8)}', publicationId: '${id(6)}', targetSlotId: '${id(7)}', revision: 4,
    platform: youtube ? 'youtube' : channel, state: 'accepted', variable: 'opening', change: '先给观众看结果', metric: 'views', sourceDeleted: false };
  const platforms = scenario ? [channel] : args.has('multi') ? ['instagram', 'tiktok'] : youtube || args.has('wrongKind') ? ['youtube'] : ['instagram'];
  if (args.has('wrongKind')) {
    item.contentType = 'image_text';
    item.content[0].kind = 'brief';
  }
  if (args.has('noBody')) item.content = [];
  let tries = args.has('accepted') ? [attempt] : [];
  let refresh, planTries;
  trpc.growth.summary.useQuery = input => {
    const [, setVersion] = useSummaryState(0);
    refresh = () => setVersion(v => v + 1);
    window.publishAnother = () => { extra = true; refresh(); };
    const moved = args.has('move') && localStorage.getItem('moved') === 'yes';
    const failed = args.has('failureAfter') && log.includes('check');
    return answer({ ...readSummary(input).data, reviewAvailable: !!scenario, asOf: '2026-12-26T12:00:00Z', tries: planTries ?? tries,
      ...(args.has('fromGoals') ? {
        stage: { id: 'stage', number: 1, startsOn: '2026-12-25', revision: 1, planRevision: 1, timeZone: 'Asia/Shanghai' },
        goals: [{ platform: 'instagram', weeks: [100,200,300,400], positioningVersionId: 'v1' }],
      } : {}),
      publications: reviewing || failed ? [...platforms.map(platform => ({
        id: platform === 'tiktok' ? '${id(9)}' : '${id(6)}', workItemId, platform,
        revision, publishedAt: scenario ? '2026-11-18T10:00:00Z' : args.has('clock') ? '2026-12-26T23:47:00Z' : null,
        state: failed ? 'failed' : platform === 'instagram' && args.get('state') || 'published', simulated: !args.has('real')
      })), ...(extra ? [{ id: '${id(30)}', workItemId: '${id(31)}', revision: 1, platform: channel,
        state: 'published', simulated: false, publishedAt: '2026-12-25T10:00:00Z' }] : [])] : [],
      slots: [
        ...(extra ? [{ id: '${id(32)}', workItemId: '${id(31)}', revision: 1, title: '刚发出的作品', state: 'taken', plannedOn: '2026-12-25', platforms: [channel] }] : []),
        ...(alternate ? [{ id: '${id(14)}', workItemId: alternate.workItemId, revision: 1, title: '第三件作品', state: 'taken', plannedOn: '2026-12-28', platforms: ['instagram'] }] : []),
        { id: '${id(7)}', workItemId: nextWork?.workItemId ?? null, revision: moved ? 2 : 1, title: '周日手作', state: nextWork ? 'taken' : 'open', plannedOn: moved ? '2026-12-28' : '2026-12-27', platforms: youtube ? ['youtube'] : [channel] },
        { id: '${id(5)}', workItemId, revision: 1, title: '周末手作', direction: '做杯子', state: 'taken', plannedOn: '2026-12-26', platforms },
      ]
    });
  };
  trpc.opc.library = { useQuery: () => {
    const [phase, change] = useSummaryState(args.get('library') || 'ready');
    window.finishLibrary = () => change('ready');
    const cached = { ...item, title: '缓存旧名' };
    const data = { businesses: [{ businessId, accounts: [{ items: [phase === 'ready' ? item : cached, ...(nextWork ? [nextWork] : [])] }] }] };
    return { ...answer(data), refetch: window.finishLibrary, isFetchedAfterMount: phase !== 'pending', isError: phase === 'error' };
  } };
  trpc.growth.workCopy = { useQuery: () => answer({ copy: {
    id: '${id(4)}', title: args.has('noTitle') ? '' : '一起来做手工', description: '', version: 2,
  } }) };
  trpc.growth.simulatePublication = { useMutation: () => ({ mutateAsync: async cmd => {
    log.push(cmd);
    if (args.has('slow')) await new Promise(resolve => { window.finishWrite = resolve; });
    if (args.has('move') && localStorage.getItem('moved') && cmd.target?.expectedRevision !== 2) {
      throw new Error('GROWTH_VERSION_CONFLICT');
    }
    if (args.has('refuse')) {
      item.content[0] = { ...item.content[0], version: 4, id: '${id(10)}', body: '另一个窗口刚保存的新稿' };
      throw new Error('GROWTH_VERSION_CONFLICT');
    }
    if (args.has('offline') && !log.includes('refetch')) throw new Error('response lost');
    if (args.has('readFail') && !args.has('commit')) return {};
    if (args.has('commit')) {
      const state = cmd.result?.kind || cmd.decision;
      if (cmd.adviceKey) {
        if (args.has('again') && tries[0]?.state === 'withdrawn' && cmd.digest !== 'b'.repeat(64))
          throw new Error('GROWTH_VERSION_CONFLICT');
        const chosen = offered.find(x => x.key === cmd.adviceKey);
        persisted = { tryId:attempt.id, item:chosen };
        tries = [{ ...attempt, ...cmd, ...chosen, state }];
        return { tryId:attempt.id };
      }
      if (args.has('delayPlan') && state === 'withdrawn') planTries = tries;
      tries = [{ ...attempt, ...cmd, state }];
      if (args.has('again') && state === 'withdrawn') { persisted = undefined; return {}; }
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
  trpc.useUtils = () => ({
    opc: { library: { fetch: async () => ({ businesses: [{ businessId, accounts: [{ items: [item,nextWork,alternate].filter(Boolean) }] }] }) } },
    growth: {
      workCopy: { fetch: async input => {
        if (alternate && input.workItemId === nextWork?.workItemId) await new Promise(resolve => window.finishFirst = resolve);
        return { copy: null };
      } },
      summary: { invalidate: async () => { log.push('check');
        if (args.has('delayPlan') && tries[0]?.state === 'withdrawn') await new Promise(resolve => setTimeout(resolve, 700));
        planTries = undefined;
        if (scenario === 'stale') revision = 2;
        refresh(); } }
    }
  });
`;

let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(fixture);
  if (process.env.WORKSPACE_V3_SHOTS) writeFileSync(process.env.WORKSPACE_V3_SHOTS + '/review.html', html);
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
    await click('12月26日 周六 · Instagram · 周末手作 · 计划');
    await browserExpect(page.getByText('已存的正文')).toHaveCount(0);
    await browserExpect(page.getByText('已保存正文 · 第 3 版')).toBeVisible();
    await click('预览模拟发布');
    await browserExpect(page.getByText('已存的正文')).toBeVisible();
    await browserExpect(page.getByText('模拟发布 · 不会发到平台，不扣积分')).toBeVisible();
    await browserExpect(page.getByText(/视频.*未附成片/)).toBeVisible();
    await click('返回修改');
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
    await click('查看单条复盘');
    await click('下一条就试它');
    await click('确认采纳');
    await click('重试同一决定');
    await browserExpect(page.getByRole('button', { name: '重试同一决定' })).toBeVisible();
    const decisions = await read();
    expect(decisions[0]).toMatchObject({ publicationId: id(6), expectedPublicationRevision: 1, target: { kind: 'slot', id: id(7), expectedRevision: 1, contentVersionId: null, copyVersionId: null },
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
    await browserExpect(main).toContainText('Instagram · 单条复盘');
    await browserExpect(main).toContainText('正文第 2 版 · 标题和简介第 1 版');
    await browserExpect(main).toContainText('Instagram · 周末手作');
    for (const text of ['从这条看出来的', '用到下一条', '怎么做', '依据', '一次只改一处，方便下次比较', '看哪个数', '观察播放量'])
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
    await click('查看单条复盘');
    await click('下一条就试它');
    await click('确认采纳');
    await click('撤回采纳');
    await click('确认撤回');
    await browserExpect(page.getByRole('main')).toContainText('已撤回');
    await browserExpect(page.getByRole('button', { name: '打开下一条' })).toHaveCount(0);
    await click('先不试');
    await browserExpect(page.getByRole('main')).toContainText('先不试，原计划保持不变。');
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
    await browserExpect(main).toContainText('TikTok · 单条复盘');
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
    const writes = main.getByRole('button', { name: /就做这条|模拟发布|编辑|撤回|采纳|下一条就试它/ });
    await page.goto(base + 'schedule');
    await browserExpect(main).toContainText('尚未发布');
    await browserExpect(writes).toHaveCount(0);
    await main.getByRole('button', { name: '收起作品卡' }).click({ timeout: 4000 });
    await main.getByRole('button', { name: '12月27日 周日 · Instagram · 周日手作 · 计划' }).click({ timeout: 4000 });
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

it('distinguishes simulated, real and unresolved results across platforms without moving the calendar', async () => {
  const platforms = ['instagram', 'tiktok'].map(platform => ({ ...brand.platforms[0], platform }));
  const summary = { source: 'live', brands: [{ ...brand, platforms }] };
  const { page, errors, close } = await openTab(browser, html, { width: 1440, height: 940, summary });
  try {
    page.setDefaultTimeout(4000);
    const base = ORIGIN + '/app/workspace?business=' + businessId + '&tab=schedule&platform=all&receipt&multi';
    const chip = (status: string) => page.getByRole('button', { name: '12月26日 周六 · Instagram、TikTok · 周末手作 · ' + status });
    const dialog = page.getByRole('dialog', { name: '作品卡' });
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
    await page.goto(base);
    const simulated = chip('模拟成功');
    await browserExpect(simulated).toHaveCSS('height', '47px');
    await browserExpect(simulated).toHaveCSS('border-top-style', 'dashed');
    await browserExpect(simulated).toHaveCSS('background-color', 'rgb(252, 249, 241)');
    await browserExpect(simulated).toContainText('模拟');
    await browserExpect(simulated.locator('svg')).toHaveCount(3);
    await page.goto(base + '&real');
    await browserExpect(chip('已发布')).toHaveCSS('background-color', 'rgb(250, 246, 235)');
    await browserExpect(chip('已发布')).toHaveCSS('border-top-style', 'solid');
    await chip('已发布').click();
    await browserExpect(dialog).toContainText('已发布');
    await browserExpect(dialog.getByText('刷新结果')).toHaveCount(0);
    await browserExpect(dialog.getByText('预览模拟发布')).toHaveCount(0);
    await page.goto(base + '&state=unknown');
    const unresolved = chip('结果待核');
    await browserExpect(unresolved).toHaveCSS('border-top-color', 'rgb(180, 83, 42)');
    const before = await unresolved.boundingBox();
    await unresolved.click();
    await browserExpect(dialog).toBeVisible();
    expect(await unresolved.boundingBox()).toEqual(before);
    await browserExpect(dialog).toContainText('结果待核');
    await browserExpect(dialog).toContainText('模拟成功');
    await browserExpect(dialog.getByText('预览模拟发布')).toHaveCount(0);
    await click('刷新结果');
    await page.keyboard.press('Escape');
    await browserExpect(dialog).toHaveCount(0);
    expect(await unresolved.boundingBox()).toEqual(before);
    await page.goto(base + '&state=failed');
    await chip('上次没成功').click();
    await browserExpect(dialog).toContainText('上次没成功');
    await click('重新预览');
    await browserExpect(dialog).toContainText('Instagram · 视频脚本');
    await click('返回修改');
    await browserExpect(dialog).toContainText('上次没成功');
    await page.goto(ORIGIN + '/app/workspace?business=' + businessId + '&tab=schedule&platform=all&failureAfter&slot=' + id(5));
    await click('预览模拟发布');
    await click('确认模拟发布');
    await browserExpect(dialog).toContainText('上次没成功');
    await browserExpect(dialog.getByText('重新预览')).toBeVisible();
    await browserExpect(dialog.getByText('重试同一次模拟')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 30000);

it('opens the requested empty day and distinguishes a missing title from a missing manuscript', async () => {
  const { page, errors, close } = await openTab(browser, html, { width: 340, height: 780, summary: { source: 'live', brands: [brand] } });
  try {
    page.setDefaultTimeout(4000);
    const base = ORIGIN + '/app/workspace?business=' + businessId + '&tab=schedule&platform=all';
    await page.goto(base + '&date=2027-01-05');
    await browserExpect(page.getByText('1月5日没有安排')).toBeVisible();
    await browserExpect(page.getByRole('heading', { name: '2027年1月' })).toBeVisible();
    await page.getByRole('button', { name: '周', exact: true }).click();
    await browserExpect(page.getByRole('heading', { name: '1月4日 – 1月10日' })).toBeVisible();
    const dialog = page.getByRole('dialog', { name: '作品卡' });
    await page.goto(base + '&slot=' + id(5) + '&noBody');
    await browserExpect(dialog).toContainText('缺少已保存的正文');
    await browserExpect(dialog).toContainText('已保存标题');
    await browserExpect(dialog.getByText('预览模拟发布')).toHaveCount(0);
    await page.goto(base + '&slot=' + id(5) + '&noTitle');
    await browserExpect(dialog).toContainText('缺少已保存的标题');
    await browserExpect(dialog).toContainText('已保存正文');
    await browserExpect(dialog.getByText('预览模拟发布')).toHaveCount(0);
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.goto(base + '&slot=' + id(7));
    await browserExpect(dialog).toContainText('计划 12月27日 周日 · 待定方向 · Instagram');
    await browserExpect(dialog.getByText('就做这条')).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 30000);

it('re-reads a stale preview and never offers a replay after an explicit refusal', async () => {
  const { page, errors, close } = await openTab(browser, html, { width: 1440, height: 900, summary: { source: 'live', brands: [brand] } });
  try {
    page.setDefaultTimeout(4000);
    const base = ORIGIN + '/app/workspace?business=' + businessId + '&slot=' + id(5) + '&refuse&platform=all&tab=';
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
    const dialog = page.getByRole('dialog');
    await page.goto(base + 'schedule');
    await browserExpect(dialog.getByRole('button', { name: 'Instagram' })).toHaveCount(0);
    await click('预览模拟发布');
    await click('确认模拟发布');
    await browserExpect(dialog).toContainText('稿件有新版本，请重新预览');
    await browserExpect(dialog).not.toContainText('结果待核');
    await click('重新预览');
    await browserExpect(dialog).toContainText('正文 · 第 4 版');
    await browserExpect(dialog).toContainText('另一个窗口刚保存的新稿');
    await page.goto(base + 'review');
    await click('下一条就试它');
    await click('确认采纳');
    await browserExpect(page.getByText('未保存。下一条的安排有变化，请重新预览。')).toBeVisible();
    await browserExpect(page.getByText('重试同一决定')).toHaveCount(0);
    await page.goto(base + 'review&accepted');
    await click('撤回采纳');
    await click('确认撤回');
    await browserExpect(page.getByText('撤回未执行。记录已更新，请重新核对。')).toBeVisible();
    await browserExpect(page.getByText('重试同一次撤回')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 30000);

it('renders each hour and an untimed plan together with the actual off-grid publication clock', async () => {
  const { page, errors, close } = await openTab(browser, html, { width: 1440, height: 900, summary: { source: 'live', brands: [brand] } });
  try {
    page.setDefaultTimeout(4000);
    const base = ORIGIN + '/app/workspace?business=' + businessId + '&platform=all&tab=';
    await page.goto(base + 'schedule&receipt&real&clock');
    const calendar = page.getByRole('region', { name: '发布排期表' });
    await browserExpect(calendar.getByText('12月1日', { exact: true })).toBeVisible();
    await calendar.getByRole('button', { name: '周', exact: true }).click();
    await browserExpect(calendar.getByText(/^([89]|1[0-9]|2[0-2]):00$/)).toHaveCount(15);
    await browserExpect(calendar.getByText('23:47 已发布', { exact: true })).toBeVisible();
    await browserExpect(calendar.getByText('周日手作')).toBeVisible();
    await page.goto(base + 'review');
    await page.getByRole('button', { name: '查看复盘建议' }).click();
    await browserExpect(page.getByRole('main')).toContainText('Instagram · 单条复盘');
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 30000);

it('refuses a rescheduled target from a second tab and requires a fresh preview', async () => {
  const { page, errors, close } = await openTab(browser, html, { summary: { source: 'live', brands: [brand] } });
  try {
    page.setDefaultTimeout(4000);
    const base = ORIGIN + '/app/workspace?business=' + businessId + '&slot=' + id(5) + '&move&commit&platform=all&tab=review';
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await page.goto(base);
    await button('下一条就试它').click();
    await browserExpect(page.getByRole('main')).toContainText('将带到 12月27日 周日');
    const other = await page.context().newPage();
    await other.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<html></html>' }));
    await other.goto(ORIGIN);
    await other.evaluate(() => localStorage.setItem('moved', 'yes'));
    await button('确认采纳').click();
    await browserExpect(page.getByRole('alert')).toContainText('下一条的安排有变化，请重新预览');
    await browserExpect(button('确认采纳')).toHaveCount(0);
    await browserExpect(page.getByRole('combobox')).toContainText('12月28日 周一');
    await button('重新预览').click();
    await browserExpect(page.getByRole('main')).toContainText('将带到 12月28日 周一');
    await button('确认采纳').click();
    await browserExpect(page.getByRole('main')).toContainText('已带到 12月28日 周一');
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 30000);

it('uses the current library name on schedule and review without renaming the next plan',async()=>{
  const {page,errors,close}=await openTab(browser,html,{summary:{source:'live',brands:[brand]}});
  try {
    for(const tab of ['schedule','review']){
      await page.goto(ORIGIN+'/app/workspace?business='+businessId+'&platform=all&renamed&tab='+tab);
      const main=page.getByRole('main');
      await browserExpect(main).toContainText('新作品名',{timeout:2000});
      await browserExpect(main).not.toContainText('周末手作');
      if(tab==='schedule')await browserExpect(main).toContainText('周日手作');
    }
    expect(errors).toEqual([]);
  }finally{await close();}
});

it('never paints stale names while waiting for the library or after a failed read', async () => {
  const { page, errors, close } = await openTab(browser, html, { summary: { source: 'live', brands: [brand] } });
  try {
    for (const phase of ['pending', 'error']) {
      await page.goto(ORIGIN + '/app/workspace?business=' + businessId + '&platform=all&renamed&tab=schedule&library=' + phase);
      const main = page.getByRole('main');
      await browserExpect(main).toContainText('周日手作');
      const visible = await page.locator('body').innerText();
      expect(visible).not.toMatch(/周末手作|缓存旧名/);
      expect(visible).toContain(phase === 'pending' ? '正在读取作品名' : '作品名暂不可用');
      await page.evaluate('window.finishLibrary()');
      await browserExpect(main).toContainText('新作品名');
      await browserExpect(main).toContainText('周日手作');
    }
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

it('does not quote a loading or failure message as a simulated work name', async () => {
  const { page, errors, close } = await openTab(browser, html, { summary: { source: 'live', brands: [brand] } });
  try {
    for (const phase of ['pending', 'error']) {
      await page.goto(ORIGIN + '/app/workspace?business=' + businessId + '&platform=all&renamed&tab=review&library=' + phase);
      const main = page.getByRole('main');
      await browserExpect(main).toContainText('打开这条作品，查看下一条的复盘建议。', { timeout: 2000 });
      await page.evaluate('window.finishLibrary()');
      await browserExpect(main).toContainText('打开作品「新作品名」');
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('keeps the review modal locked during adoption and withdrawal, including Esc and backdrop clicks', async () => {
  const { page, errors, close } = await openTab(browser, html, { summary: { source: 'live', brands: [brand] } });
  try {
    page.setDefaultTimeout(4000);
    await page.goto(ORIGIN + '/app/workspace?business=' + businessId + '&tab=review&platform=instagram&slow&commit&slot=' + id(5));
    const modal = page.getByRole('dialog', { name: /^(复盘 · 周末手作|确认下一条怎么试)$/ });
    const button = (name: string) => modal.getByRole('button', { name, exact: true });
    for (const [prepare, confirm, message] of [
      ['下一条就试它', '确认采纳', '已采纳 · 待验证'],
      ['撤回采纳', '确认撤回', '已撤回'],
    ] as const) {
      await button(prepare).click();
      await button(confirm).click();
      await browserExpect(button('关闭单条复盘')).toBeDisabled();
      await browserExpect(modal.getByRole('link', { name: '资料库' })).toHaveCount(0);
      await page.keyboard.press('Escape');
      await page.mouse.click(2, 2);
      await browserExpect(modal).toBeVisible();
      await page.evaluate('window.finishWrite()');
      await browserExpect(modal).toContainText(message);
      await browserExpect(button('关闭单条复盘')).toBeEnabled();
    }
    await page.keyboard.press('Escape');
    await browserExpect(modal).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 30000);

it('puts the primary review action first and keeps the comparison names on one line', async () => {
  const { page, errors, close } = await openTab(browser, html, { width: 375, height: 812, summary: { source: 'live', brands: [brand] } });
  try {
    page.setDefaultTimeout(4000);
    await page.goto(ORIGIN + '/app/workspace?business=' + businessId + '&tab=review&platform=instagram&slot=' + id(5));
    const dialog = page.getByRole('dialog', { name: /^(复盘 · 周末手作|确认下一条怎么试)$/ });
    await browserExpect(dialog.locator('h2')).toHaveCSS('outline-style', 'none');
    for (const name of ['周末手作', '周日手作']) {
      const title = dialog.locator('b').filter({ hasText: name });
      await browserExpect(title).toHaveAttribute('title', name);
      await browserExpect(title).toHaveCSS('white-space', 'nowrap');
      await browserExpect(title).toHaveCSS('text-overflow', 'ellipsis');
    }
    for (const [primary, secondary] of [['下一条就试它', '先不试'], ['确认采纳', '返回']] as const) {
      const action = dialog.getByRole('button', { name: primary, exact: true });
      await browserExpect(action.locator('..').getByRole('button')).toHaveText(primary === '下一条就试它' ? [primary, '换一处试', secondary] : [primary, secondary]);
      await browserExpect(dialog.getByRole('button', { name: secondary, exact: true })).toHaveCSS('border-top-width', '0px');
      if (primary === '下一条就试它') await action.click();
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('survives repeated Escape while saving, then closes and reopens the same review', async () => {
  const { page, errors, close } = await openTab(browser, html, { summary: { source: 'live', brands: [brand] } });
  try {
    page.setDefaultTimeout(4000);
    const platform = ORIGIN + '/app/workspace?business=' + businessId + '&tab=review&platform=instagram';
    await page.goto(platform + '&slow&commit');
    const open = page.getByRole('button', { name: '查看单条复盘', exact: true });
    const modal = page.getByRole('dialog', { name: /^(复盘 · 周末手作|确认下一条怎么试)$/ });
    const button = (name: string) => modal.getByRole('button', { name, exact: true });
    await open.click();
    await button('下一条就试它').click();
    await button('确认采纳').click();
    await browserExpect(button('关闭单条复盘')).toBeDisabled();
    for (let i = 0; i < 4; i++) await page.keyboard.press('Escape');
    await browserExpect(modal).toBeVisible({ timeout: 1500 });
    await browserExpect(button('关闭单条复盘')).toBeDisabled();
    await browserExpect(page).toHaveURL(platform + '&slot=' + id(5));
    await page.evaluate('window.finishWrite()');
    await browserExpect(modal).toContainText('已采纳 · 待验证');
    await browserExpect(modal.getByText('已采纳 · 待验证', { exact: true })).toHaveCSS('font-size', '14px');
    expect(await page.evaluate('window.deliveryLog.filter(entry => typeof entry === "object").length')).toBe(1);
    await button('关闭单条复盘').click();
    await browserExpect(page).toHaveURL(platform);
    await open.click();
    await browserExpect(modal).toContainText('已采纳 · 待验证');
    await modal.evaluate(dialog => (dialog as HTMLDialogElement).close());
    await browserExpect(page).toHaveURL(platform);
    await browserExpect(open).toBeFocused();
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

it('does not quote placeholders in the preview or the accepted destination and recovers inside the dialog', async () => {
  const { page, errors, close } = await openTab(browser, html, { width: 360, height: 660, summary: { source: 'live', brands: [brand] } });
  try {
    page.setDefaultTimeout(4000);
    const base = ORIGIN + '/app/workspace?business=' + businessId + '&tab=review&platform=instagram&nextWork&slot=' + id(5);
    const modal = page.getByRole('dialog');
    for (const suffix of ['&library=pending', '&accepted&library=error']) {
      await page.goto(base + suffix);
      const failed = suffix.includes('error');
      await browserExpect(modal).toContainText(failed ? '作品名暂不可用' : '正在读取作品名');
      if (!failed) await modal.getByRole('button', { name: '下一条就试它' }).click();
      await browserExpect(modal).toContainText((failed ? '已带到' : '将带到') + ' 12月27日 周日 的这条作品');
      await browserExpect(modal).not.toContainText(/「(作品名暂不可用|正在读取作品名)|缓存旧名|周末手作/);
      expect(await modal.evaluate(el => el.scrollWidth <= el.clientWidth && el.clientHeight <= innerHeight)).toBe(true);
      if (failed) await modal.getByRole('button', { name: '重新读取' }).click();
      else await page.evaluate('window.finishLibrary()');
      await browserExpect(modal).toContainText('「第二件作品」');
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 30000);

it('keeps live views separate from practice and makes a stale review address dismissible', async () => {
  const works = [{ id: id(2), publications: [{ platform: 'instagram', status: 'published', publishedOn: '2026-12-26', reach: 1245 }] }];
  const { page, errors, close } = await openTab(browser, html, { summary: { source: 'live', brands: [{ ...brand, works }] } });
  try {
    page.setDefaultTimeout(4000);
    const base = ORIGIN + '/app/workspace?business=' + businessId + '&tab=review&platform=instagram&real&slot=';
    await page.goto(base + id(5));
    const modal = page.getByRole('dialog');
    await browserExpect(modal).toContainText('1,245 次播放');
    await browserExpect(modal).not.toContainText(/模拟|练习建议|下一条/);
    await page.goto(base + id(99));
    await browserExpect(modal).toContainText('这条作品已不在当前计划里');
    await page.keyboard.press('Escape');
    await browserExpect(modal).toHaveCount(0);
    await browserExpect(page.getByText('每条作品', { exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 30000);

it.each(['opening','title','cover','ending'])('retries the identical YouTube %s decision and reconsiders without a second rejection', async part => {
  const width = part === 'cover' ? 375 : part === 'title' ? 1280 : 1440;
  const platforms = [{ ...brand.platforms[0], platform:'youtube' }];
  const {page,errors,close} = await openTab(browser, html, { width, summary:{source:'live', brands:[{...brand,platforms}]} });
  const url = ORIGIN + '/app/workspace?business=' + businessId + '&tab=review&youtube&platform=youtube&slot=' + id(5);
  const click = (name:string) => page.getByRole('button',{name,exact:true}).click();
  const log = () => page.evaluate<unknown[]>('window.deliveryLog.filter(x=>typeof x==="object")');
  const shot = async (name:string) => {
    if (process.env.WORKSPACE_V3_SHOTS) await page.screenshot({path: process.env.WORKSPACE_V3_SHOTS + '/' + [part,width,name].join('-') + '.png'});
  };
  const pick = async () => {
    await browserExpect(page.getByRole('heading',{name:'下一条只试哪一处'})).toBeFocused();
    await browserExpect(page.getByRole('radio')).toHaveCount(4);
    await page.getByRole('radio').nth(['opening','title','cover','ending'].indexOf(part)).check();
    await shot('pick');
    await click('就试这一处');
    await shot('card');
  };
  try {
    page.setDefaultTimeout(4000);
    await page.goto(url);
    await click('换一处试');
    await pick();
    await click('下一条就试它');
    await shot('preview');
    await click('返回');
    await browserExpect(page.getByRole('button',{name:'下一条就试它'})).toBeFocused();
    expect(await log()).toEqual([]);
    await click('下一条就试它');
    await click('确认采纳');
    await browserExpect(page.getByRole('button',{name:'重试同一决定'})).toBeVisible();
    await page.keyboard.press('Escape');
    await browserExpect(page.getByRole('button',{name:'关闭单条复盘'})).toBeDisabled({timeout:1000});
    await click('重试同一决定');
    const commands = await log();
    expect(commands).toEqual([commands[0],commands[0]]);
    expect(commands[0]).toMatchObject({variable:part,metric:part==='ending'?'comments':'views'});
    await page.goto(url+'&commit');
    await click('换一处试');
    await pick();
    await click('先不试');
    await click('重新选一处');
    await click('返回');
    await click('重新选一处');
    await pick();
    await click('先不试');
    expect(await log()).toHaveLength(1);
    await click('重新选一处');
    await pick();
    await click('下一条就试它');
    await click('确认采纳');
    await browserExpect(page.getByText('已采纳 · 待验证')).toBeVisible();
    await shot('accepted');
    await browserExpect(page.getByRole('button',{name:'换一处试'})).toHaveCount(0);
    expect(await log()).toMatchObject([{variable:part,decision:'rejected'},{variable:part,decision:'accepted'}]);
    await click('撤回采纳');
    await click('确认撤回');
    await click('换一处试');
    await browserExpect(page.getByRole('radio')).toHaveCount(4);
    expect(errors).toEqual([]);
  } finally { await close(); }
},30000);

it('ignores the slow first manuscript after switching the target', async () => {
  const { page, errors, close } = await openTab(browser, html, { summary: { source:'live', brands:[brand] } });
  try {
    page.setDefaultTimeout(4000);
    await page.goto(ORIGIN + '/app/workspace?business=' + businessId + '&tab=review&race&nextWork&platform=instagram&slot=' + id(5));
    await page.getByRole('button',{name:'下一条就试它'}).click();
    const confirm = page.getByRole('button',{name:'确认采纳'});
    await browserExpect(confirm).toBeDisabled();
    await page.getByRole('combobox').selectOption(id(14));
    await browserExpect(confirm).toBeEnabled();
    await page.evaluate('window.finishFirst()');
    await confirm.click();
    expect(await page.evaluate('window.deliveryLog[0].target')).toMatchObject({id:id(14),contentVersionId:id(13)});
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('restores focus to the matching review button when opened from the goals canvas', async () => {
  const { page, errors, close } = await openTab(browser, html, { summary: { source: 'live', brands: [brand] } });
  try {
    await page.goto(ORIGIN + '/app/workspace?fromGoals&receipt');
    await page.getByRole('main').getByRole('button', { name: /周末手作/ }).click({ timeout: 4000 });
    await page.getByRole('button', { name: '关闭单条复盘' }).click({ timeout: 4000 });
    await browserExpect(page.getByRole('button', { name: '查看单条复盘', exact: true })).toBeFocused();
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 12000);

it.each(['full','missing','one','x'])('reviews a live-shaped %s publication across months on synthetic data', async scenario => {
  const platform = scenario === 'x' ? 'x' : 'instagram';
  const width = scenario === 'x' ? 375 : 1440;
  const summary = { source: 'live', brands: [{ ...brand, platforms: [{ ...brand.platforms[0], platform }] }] };
  const { page, errors, close } = await openTab(browser, html, { width, summary });
  try {
    page.setDefaultTimeout(5000);
    const url = ORIGIN + '/app/workspace?business=' + businessId + '&tab=review&platform=' + platform + '&real&commit&scenario=' + scenario;
    await page.goto(url);
    await browserExpect(page.getByText('1,077 次' + (platform === 'x' ? '展示' : '播放'), { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '查看单条复盘' }).click();
    const dialog = page.getByRole('dialog');
    await browserExpect(dialog).toContainText('11月18日');
    await browserExpect(dialog).toContainText('资料库');
    await browserExpect(dialog).not.toContainText(/模拟发布|练习建议|已看成片/);
    if (scenario === 'one') {
      await browserExpect(dialog).toContainText('再发几条才能比较');
      await browserExpect(dialog).not.toContainText(/排第|这条采纳过的建议/);
    } else {
      await browserExpect(dialog).toContainText('6 条里排第 1');
      await browserExpect(dialog).toContainText('这条采纳过的建议');
      await browserExpect(dialog).toContainText('是否照做还未核实。同一做法已采纳 2 条');
    }
    const numbers = dialog.locator('dl').last().locator('dd');
    expect(await numbers.allTextContents()).toEqual(scenario === 'missing'
      ? ['1,077','暂无数据','暂无数据','暂无数据'] : ['1,077','56','5.2%','3']);
    if (platform === 'x') {
      await browserExpect(dialog).not.toContainText('播放');
      await browserExpect(dialog).toContainText('不含收藏');
    }
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth && el.clientHeight <= innerHeight)).toBe(true);
    if (process.env.WORKSPACE_V3_SHOTS) {
      await page.screenshot({ path: process.env.WORKSPACE_V3_SHOTS + '/review-' + scenario + '.png' });
    }
    if (width === 375 && process.env.WORKSPACE_V3_SHOTS) {
      await numbers.last().scrollIntoViewIfNeeded();
      await page.screenshot({ path: process.env.WORKSPACE_V3_SHOTS + '/review-x-details.png' });
    }
    await dialog.getByRole('button', { name: '换一处试' }).click();
    if (platform === 'x') await browserExpect(dialog).not.toContainText('封面');
    await dialog.getByRole('radio', { name: /结尾/ }).check();
    await dialog.getByRole('button', { name: '就试这一处' }).click();
    await dialog.getByRole('button', { name: '下一条就试它' }).click();
    expect(await page.evaluate('window.deliveryLog')).toEqual([]);
    await dialog.getByRole('button', { name: '确认采纳' }).click();
    await browserExpect(dialog).toContainText('已采纳 · 待验证');
    expect(await page.evaluate('window.deliveryLog[0]')).toMatchObject({ publicationId: id(6), variable: 'ending', metric: 'comments' });
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 30000);

it('preserves the preview and identical retry when an unrelated publication arrives', async () => {
  const { page, close, errors } = await openTab(browser, html, { summary: { source: 'live', brands: [brand] } });
  try {
    page.setDefaultTimeout(4000);
    await page.goto(ORIGIN + '/app/workspace?business=' + businessId + '&tab=review&platform=instagram&real&scenario=full&slot=' + id(5));
    const dialog = page.getByRole('dialog');
    const click = (name: string) => dialog.getByRole('button', { name, exact: true }).click();
    await click('换一处试');
    await dialog.getByRole('radio', { name: /结尾/ }).check();
    await click('就试这一处');
    await click('下一条就试它');
    await page.evaluate('window.publishAnother()');
    await browserExpect(page.getByText('刚发出的作品', { exact: true }).first()).toBeAttached();
    await browserExpect(dialog).toContainText('观察评论数');
    expect(await page.evaluate('window.reviewIds')).toEqual([id(6)]);
    await click('确认采纳');
    await browserExpect(dialog).toContainText('未收到明确回复');
    await click('重试同一决定');
    const saves = await page.evaluate<unknown[]>('window.deliveryLog.filter(x=>typeof x==="object")');
    expect(saves).toHaveLength(2);
    expect(saves[0]).toMatchObject({ variable: 'ending', publicationId: id(6) });
    expect(saves[1]).toEqual(saves[0]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 30000);

it.each(['stale','last','absent'])('handles %s publication results without a misleading success indicator', async scenario => {
  const { page, close, errors } = await openTab(browser, html, { summary: { source: 'live', brands: [brand] } });
  try {
    page.setDefaultTimeout(4000);
    await page.goto(ORIGIN + '/app/workspace?business=' + businessId + '&tab=review&platform=instagram&real&slot=' + id(5) + '&scenario=' + scenario);
    const dialog = page.getByRole('dialog');
    if (scenario === 'stale') {
      await dialog.getByRole('button', { name: '重新读取数据' }).click();
      await browserExpect(dialog).toContainText('1,077 次播放');
      expect(await page.evaluate('window.deliveryLog')).toEqual(['check','refetch']);
    } else {
      const top = dialog.locator('[data-first="false"]');
      await browserExpect(top).toContainText(scenario === 'absent' ? '暂无数据' : '排第 6');
      await browserExpect(dialog).toContainText(scenario === 'absent' ? '这条的观察指标暂无数据' : '这条现在 3 条评论');
      await browserExpect(top.locator('strong').last()).toHaveCSS('border-top-width', scenario === 'absent' ? '0px' : '7px');
      if (process.env.WORKSPACE_V3_SHOTS) await page.screenshot({ path: process.env.WORKSPACE_V3_SHOTS + '/review-' + scenario + '.png' });
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 30000);

it('returns from a preview to both publications without adopting or mixing their results', async () => {
  const { page, close, errors } = await openTab(browser, html, { summary: { source: 'live', brands: [brand] } });
  try {
    page.setDefaultTimeout(4000);
    await page.goto(ORIGIN + '/app/workspace?business=' + businessId + '&tab=review&platform=instagram&real&scenario=full');
    const review = (slot: number) => page.getByRole('button', { name: '查看单条复盘', exact: true })
      .and(page.locator('[data-review-slot="' + id(slot) + '"]'));
    const dialog = page.getByRole('dialog');
    await review(5).click();
    await dialog.getByRole('button', { name: '下一条就试它' }).click();
    await page.evaluate('window.publishAnother()');
    await browserExpect(review(32)).toBeAttached();
    await browserExpect(dialog.getByRole('button', { name: '确认采纳' })).toBeEnabled();
    await dialog.getByRole('button', { name: '关闭单条复盘' }).click();
    await browserExpect(review(5)).toBeFocused();
    await browserExpect(review(5).locator('..')).toContainText('1,077 次播放');
    await browserExpect(review(32).locator('..')).toContainText('246 次播放');
    await review(32).click();
    await browserExpect(dialog).toContainText('刚发出的作品');
    await browserExpect(dialog).toContainText('246');
    await browserExpect(dialog).not.toContainText('1,077');
    expect(await page.evaluate('window.deliveryLog')).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

it('desktop advice shows evidence, withholds wait-only adoption and retries only the original choice', async () => {
  const { page, close, errors } = await openTab(browser, html, { width: 1440, height: 900, summary: { source: 'live', brands: [brand] } });
  try {
    page.setDefaultTimeout(5000);
    const url = ORIGIN + '/app/workspace?business=' + businessId + '&tab=review&platform=instagram&real&scenario=full&advice&slot=' + id(5);
    const dialog = page.getByRole('dialog');
    const button = (name: string) => dialog.getByRole('button', { name, exact: true });
    await page.goto(url + '&exhausted');
    await browserExpect(dialog).toContainText('能试的几处都试过了');
    expect(await button('换一处试').count()).toBe(0);
    expect(await button('下一条就试它').count()).toBe(0);
    await page.goto(url + '&direction&commit');
    await button('下一条就试它').click();
    await browserExpect(dialog).not.toContainText('记为待验证的经验');
    await button('确认采纳').click();
    await browserExpect(dialog).toContainText('已采纳');
    await page.goto(url + '&wait');
    await browserExpect(dialog).toContainText('还不到 7 天');
    expect(await button('下一条就试它').count()).toBe(0);
    await button('换一处试').click();
    await button('就试这一处').click();
    await browserExpect(dialog).toContainText('缩短铺垫');
    await page.goto(url);
    await browserExpect(dialog).toContainText('互动率 2%，以往 5 条的中位数 5%');
    await browserExpect(dialog).toContainText('补一张后台截图');
    await button('下一条就试它').click();
    await button('确认采纳').click();
    await button('重试同一决定').click();
    const saves = await page.evaluate<unknown[]>('window.deliveryLog.filter(x=>typeof x==="object")');
    expect(saves).toHaveLength(2);
    expect(saves[1]).toEqual(saves[0]);
    expect(saves[0]).toMatchObject({ adviceKey: 'format-0', digest: 'a'.repeat(64), target: { id: id(7) } });
    expect(saves[0]).not.toHaveProperty('basis');
    await page.goto(url + '&refuse');
    await button('下一条就试它').click();
    await button('确认采纳').click();
    await browserExpect(dialog).toContainText('重新查看建议');
    expect(await button('确认采纳').count()).toBe(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 30000);

it('desktop advice retains saved evidence and never substitutes a draft-incompatible choice', async () => {
  const { page, close, errors } = await openTab(browser, html, { width: 1440, height: 900, summary: { source: 'live', brands: [brand] } });
  try {
    page.setDefaultTimeout(5000);
    const url = ORIGIN + '/app/workspace?business=' + businessId + '&tab=review&platform=instagram&real&scenario=full&advice&slot=' + id(5);
    const dialog = page.getByRole('dialog');
    const button = (name: string) => dialog.getByRole('button', { name, exact: true });
    for (const mode of ['&commit', '&readFail&commit']) for (const [suffix, title, evidence] of [
      ['&race&format', '改形式', '互动率 2%，以往 5 条的中位数 5%'],
      ['', '改形式', '互动率 2%，以往 5 条的中位数 5%'],
      ['&direction', '按计划换方向', '下一条还在试方向'],
      ['&direction&same', '按计划换一个例子', '下一条还在试方向'],
      ['&race', '改长度', '只是猜想'],
    ] as const) {
      await page.goto(url + mode + suffix);
      if (suffix === '&race') {
        await button('换一处试').click();
        await dialog.getByText('长度', { exact: true }).click();
        await button('就试这一处').click();
      }
      await button('下一条就试它').click();
      await browserExpect(dialog.locator('option')).toHaveCount(1);
      await button('确认采纳').click();
      await browserExpect(dialog).toContainText(mode === '&commit' ? '已采纳' : '决定已保存');
      await browserExpect(dialog).toContainText('周日手作');
      await browserExpect(dialog).not.toContainText(/请重新选择下一条|没有可用的下一条安排/);
      await browserExpect(dialog).toContainText(title);
      await browserExpect(dialog).toContainText(evidence);
    }
    await page.goto(url + '&race');
    await button('换一处试').click();
    await dialog.getByText('结尾', { exact: true }).click();
    await button('就试这一处').click();
    await button('下一条就试它').click();
    await dialog.locator('select').selectOption(id(14));
    await browserExpect(dialog).toContainText('改结尾');
    await button('确认采纳').click();
    expect(await page.evaluate('window.deliveryLog.find(x=>typeof x==="object")'))
      .toMatchObject({ variable: 'ending', metric: 'comments', target: { id: id(14) } });
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 30000);

it('desktop advice preserves a decision when both save response and refetch are lost', async () => {
  const { page, close, errors } = await openTab(browser, html, { width: 1440, height: 900, summary: { source: 'live', brands: [brand] } });
  try {
    page.setDefaultTimeout(5000);
    const url = ORIGIN + '/app/workspace?business=' + businessId + '&tab=review&platform=instagram&real&scenario=full&advice&slot=' + id(5);
    const dialog = page.getByRole('dialog');
    const button = (name: string) => dialog.getByRole('button', { name, exact: true });
    await page.goto(url + '&offline&commit');
    await button('下一条就试它').click();
    await button('确认采纳').click();
    await browserExpect(button('重试同一决定')).toBeEnabled();
    await browserExpect(dialog).toContainText('互动率 2%，以往 5 条的中位数 5%');
    await button('重试同一决定').click();
    await browserExpect(dialog).toContainText('已采纳');
    await browserExpect(dialog).toContainText('互动率 2%，以往 5 条的中位数 5%');
    const saves = await page.evaluate<unknown[]>('window.deliveryLog.filter(x=>typeof x==="object")');
    expect(saves).toHaveLength(2);
    expect(saves[0]).toHaveProperty('requestId');
    expect(saves[1]).toEqual(saves[0]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 30000);

it('desktop advice retains definitive outcomes on read failure and refreshes on withdrawal', async () => {
  const { page, close, errors } = await openTab(browser, html, { width: 1440, height: 900, summary: { source: 'live', brands: [brand] } });
  try {
    page.setDefaultTimeout(5000);
    const url = ORIGIN + '/app/workspace?business=' + businessId + '&tab=review&platform=instagram&real&scenario=full&advice&slot=' + id(5);
    const dialog = page.getByRole('dialog');
    const click = (name: string) => dialog.getByRole('button', { name, exact: true }).click();
    for (const suffix of ['&readFail', '&readFail&refuse', '&readFail&commit',
      '&again&commit', '&again&commit&delayPlan', '&again&commit&delayAdvice']) {
      await page.goto(url + suffix);
      await click('下一条就试它');
      await click('确认采纳');
      if (suffix.includes('readFail')) {
        await browserExpect(dialog).toContainText(suffix.includes('refuse') ? '未保存' : '决定已保存');
        await browserExpect(dialog).toContainText('互动率 2%');
        await page.keyboard.press('Escape');
        await browserExpect(dialog).toHaveCount(0);
      } else {
        await click('撤回采纳');
        await click('确认撤回');
        if (suffix.includes('delayAdvice')) {
          await page.waitForTimeout(350);
          await browserExpect(dialog.getByText('下一条就试它')).toHaveCount(0);
        }
        await browserExpect(dialog).toContainText('已撤回');
        expect(await page.evaluate('window.deliveryLog.filter(x=>x==="refetch").length')).toBe(2);
        await click('下一条就试它');
        await click('确认采纳');
        await browserExpect(dialog).toContainText('已采纳');
        expect(await page.evaluate('window.deliveryLog.filter(x=>x.adviceKey).at(-1).digest')).toBe('b'.repeat(64));
      }
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 30000);

it('desktop advice handles legacy decisions and immediate offline refetches with the real query client', async () => {
  const entry = `
    import { createElement as h, useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import '@/app/globals.css';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { trpc } from '@/trpc/client';
    import { transportLink } from '@/trpc/transport-link';
    import { Review } from '@/components/workspace-v3/delivery/review';
    const businessId = '${businessId}', workItemId = '${id(2)}', slotId = '${id(5)}', platform = 'instagram';
    const facts = { businessId, reviewAvailable:true, stage:null, today:'2026-12-26', asOf:'2026-12-26T06:00:00Z',
      days:[], goals:[], lessons:[], connections:[], undated:[], waiting:[], tries:[],
      publications:[{id:'${id(6)}', workItemId, platform, revision:1, publishedAt:'2026-11-18T10:00:00Z', state:'published', simulated:false}],
      slots:[
        {id:'${id(7)}', workItemId:null, revision:1, title:'周日手作', state:'open', plannedOn:'2026-12-27', platforms:[platform]},
        {id:slotId, workItemId, revision:1, title:'周末手作', state:'taken', plannedOn:'2026-12-26', platforms:[platform]}] };
    const results = [{id:'${id(6)}', revision:1, platform, reach:1077, comments:3, shares:3, interactions:56, rate:0.05,
      day7:970, samples:6, place:1, suggestion:'opening', attempt:null, digest:'a'.repeat(64),
      advice:[{ key:'format-0', variable:'format', reason:'第七天的数据低于平时', change:'改用前后对比', metric:'views',
        facts:[{ name:'engage_rate', value:0.02, median:0.05, count:5, source:'computed' }] }] }];
    const args = new URLSearchParams(location.search);
    const legacy = args.has('legacy'), draft = args.has('draft');
    if (legacy) { delete results[0].advice; delete results[0].digest; }
    if (draft) Object.assign(facts.slots[0], { workItemId:'${id(12)}', state:'taken' });
    const item = { workItemId:'${id(12)}', sourceAvailable:true, contentType:'video', content:[{id:'${id(13)}', kind:'script', version:1}] };
    const responses = { 'growth.summary':facts, 'growth.reviewResults':results, 'growth.workCopy':{copy:null},
      'opc.library':{businesses:[{businessId, accounts:[{items:[item]}]}]} };
    let saved = false;
    const link = transportLink({url:location.origin+'/api/trpc', maxItems:10, headers:()=>({}), fetch:async (input, init) => {
      const url = new URL(input);
      if (saved && !legacy && !draft) {
        if (url.pathname.includes('reviewResults')) window.readFailed = true;
        throw new TypeError('Failed to fetch');
      }
      const payload = url.pathname.split('/').pop().split(',').map(path => {
        if (path === 'growth.decideReview') {
          saved = true;
          const body = JSON.parse(init.body);
          const cmd = body[0] ?? body;
          facts.tries = [{ ...cmd, id:'${id(81)}', targetSlotId:cmd.target?.id, revision:1, platform, state:cmd.decision, sourceDeleted:false }];
        }
        return { result:{ data:responses[path] ?? {} } };
      });
      return Response.json(url.searchParams.has('batch') ? payload : payload[0]);
    }});
    const queryClient = new QueryClient({defaultOptions:{queries:{retry:false}}});
    const client = trpc.createClient({links:[link]});
    function Host() {
      const q = trpc.growth.summary.useQuery({businessId});
      const [closed, close] = useState(false);
      return q.data && !closed ? h(Review,{closeReview:()=>close(true),view:{tab:'review',platform,brand:${JSON.stringify(brand)}},facts:q.data,slotId,open(){}}) : null;
    }
    createRoot(document.getElementById('root')).render(h(trpc.Provider,{client,queryClient},
      h(QueryClientProvider,{client:queryClient},h(Host))));
  `;
  const bundle = await buildWorkspacePage('', entry);
  if (process.env.WORKSPACE_V3_SHOTS) writeFileSync(process.env.WORKSPACE_V3_SHOTS + '/offline.html', bundle);
  const { page, close, errors } = await openTab(browser, bundle);
  try {
    await page.goto(ORIGIN + '/review');
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: '下一条就试它' }).click();
    await dialog.getByRole('button', { name: '确认采纳' }).click();
    await page.waitForFunction('window.readFailed');
    await browserExpect(dialog).toContainText('决定已保存');
    await browserExpect(dialog).toContainText('互动率 2%');
    await browserExpect(dialog).toContainText('周日手作');
    await page.keyboard.press('Escape');
    await browserExpect(dialog).toHaveCount(0);
    for (const mode of ['legacy', 'legacy&draft', 'draft']) {
      for (const accept of [true, false]) {
        await page.goto(ORIGIN + '/review?' + mode);
        const button = (name: string) => dialog.getByRole('button', { name, exact: true });
        if (accept) {
          await button('下一条就试它').click();
          await button('确认采纳').click();
          await browserExpect(dialog).toContainText('已采纳');
          await browserExpect(button('撤回采纳')).toBeEnabled();
        } else {
          await button('先不试').click();
          await browserExpect(dialog).toContainText('先不试，原计划保持不变');
          await browserExpect(button('重新选一处')).toBeEnabled();
        }
        await browserExpect(dialog).not.toContainText('刷新后查看');
      }
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 30000);
