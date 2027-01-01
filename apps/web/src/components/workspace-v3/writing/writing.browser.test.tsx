/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as check, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

const account = '5a000000-0000-4000-8000-000000000001';
const summary = { source: 'live', brands: [{ id: account, name: '阳台花园', asOf: '2026-12-26',
  platforms: [{ platform: 'instagram', name: '阳台花园', handle: null, fans: 10, weekNewFans: null, readOn: null }], works: [] }] };
let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(`
    const platform = window.testSummary.brands[0].platforms[0].platform;
    const change = { platform, id: 'test', state: 'accepted', targetSlotId: 'first', change: '开头先展示成品',
      metric: 'views', publicationId: 'pub', variable: 'opening' };
    const query = fn => ({ useQuery(input) {
      const [, refresh] = useSummaryState(0);
      return { ...answer(fn(input)), refetch: async () => refresh(n => n + 1) };
    } });
    const mutation = mutateAsync => ({ useMutation: () => ({ mutateAsync }) });
    const daily = sessionStorage.daily;
    if (daily) trpc.growth.canvas = { useQuery: () => { throw Error('legacy work requested the platform canvas'); } };
    let refreshPlan;
    const plan = query(({businessId}) => ({
      businessId, ...(daily ? {dayActorId:'u1', legacyWorks:['writing']} : {}),
      ...(sessionStorage.managed ? {independentWorks: [], bindings: {instagram:'binding'}} : {}),
      today: '2026-12-26', stage: { number: 1, startsOn: '2026-12-26' },
      goals: [{platform, positioningVersionId: 'version', weeks: [100, 200, 300, 400]}],
      lessons: [], connections: [], days: [], undated: [], waiting: [], daysFrom: '2026-12-26',
      publications: [{id: 'pub', platform, state: 'published', simulated: true, workItemId: 'previous'}],
      tries: [{...change, sourceDeleted: !!sessionStorage.deleted}],
      slots: daily ? [] : [{id:'before', title:'如何选好花盆', platforms:[platform], plannedOn:'2026-12-25', state:'taken', workItemId:'previous'},
        { id: 'first', legacy:!!sessionStorage.managed, title:sessionStorage.topic || '如何种好薄荷', platforms:[platform], plannedOn:'2026-12-26',
        state: sessionStorage.work ? 'taken' : 'open', workItemId: sessionStorage.work || null, revision: 1 }],
    }));
    trpc.growth.summary = { useQuery(input) {
      const result = plan.useQuery(input);
      const [patch, set] = useSummaryState(() => sessionStorage.initialOn
        ? { calendarReady:true, dayActorId:'u1' } : {});
      window.refreshCapabilities = set;
      result.data = { ...result.data, ...patch };
      result.dataUpdatedAt = patch.stamp || 1;
      refreshPlan = result.refetch;
      return result;
    } };
    trpc.useUtils = () => ({
      client:{growth:{
        today:{query:async()=>({businessId:'${account}',day:'2026-12-26',zone:'UTC',recorded:true,global:[1,0],selected:[1,0],simulated:[0,0],
          tasks:[{slotId:daily==='outside'?null:daily,workId:'writing',taskKey:'draft',platforms:[platform],label:'今日旧稿',
            stageId:daily==='previous'?'old':daily==='outside'?null:'current',node:'final',simulated:false,status:'open',auto:'P1',manual:null}]})},
        dayApply:{mutate:async p=>({day:p.day,op:p.op})}
      }},
      opc: { library: { cancel: async () => {} } },
      growth: { summary: { invalidate: () => refreshPlan() } },
    });
    trpc.growth.simulationReceipt = query(() => ({ contentVersion: 4, copyVersion: 3 }));
    trpc.growth.decideReview = mutation(async () => { throw Error(); });
    trpc.growth.settleTry = mutation(async () => { throw Error(); });
    trpc.opc.businesses = query(() => [{ businessId:'${account}', drafts:[{draftId:'older'}, {draftId:'draft'}], currentSourceVersionId:'version' }]);
    trpc.opc.read = query(({draftId}) => ({ draftId, snapshot:{ state:'published' }, report:{
      available:true, id:draftId === 'older' ? 'old' : 'version', report:{ generatedReport:{ data:{ data:{
        audience:{core:'花园爱好者'}, topics:[{title:'如何种好薄荷', tests:draftId === 'older' ? '旧试验' : '养护技巧能否带来收藏', forWhom:'薄荷新手', watch:'收藏量'}]
      } } } }
    }}));
    trpc.growth.startWork = mutation(async ({slotId, title, platform: selected}) => {
      if (slotId !== 'first' || sessionStorage.work || selected !== platform) throw Error();
      sessionStorage.topic = title;
      sessionStorage.work = 'writing';
      if (window.holdStart) {
        window.refreshCapabilities({dayActorId:'u1', stamp:2});
        await new Promise(resolve => { window.finishStart = resolve; });
      }
      return { workItemId:'writing' };
    });
    trpc.growth.scheduleRead = query(() => ({events:[]}));
    const copies = () => JSON.parse(sessionStorage.copies || '[]');
    trpc.growth.workCopy = query(({version}) => ({copy: copies().at(version ? version - 1 : -1) || null}));
    trpc.growth.saveCopy = mutation(async patch => {
      const rows = copies();
      if (patch.expectedVersion !== rows.length) throw Error('GROWTH_VERSION_CONFLICT');
      const copy = { ...rows.at(-1), ...patch, version:rows.length + 1, id:'copy' + rows.length };
      sessionStorage.copies = JSON.stringify([...rows,copy]);
      return copy;
    });
    trpc.opc.library = query(() => ({businesses: [{businessId: '${account}', accounts: [{items: [{
      title: sessionStorage.topic, workItemId:'writing', sourceAvailable:true,
      contentType: platform === 'youtube' && !sessionStorage.wrongFormat ? 'video' : 'image_text',
      content: JSON.parse(sessionStorage.bodies || '[]'),
    }]}]}]}));
    trpc.firstLoop = { access: query(() => sessionStorage.allowed ? { actor:'writer' } : null) };
    trpc.growth.simulateScript = mutation(async input => {
      sessionStorage.simulations = String(Number(sessionStorage.simulations || 0) + 1);
      if (!sessionStorage.allowed || platform !== 'youtube' || input.businessId !== '${account}' ||
        input.workItemId !== 'writing' || input.slotId !== 'first' || !input.requestId) throw Error();
      if (sessionStorage.bodies) throw Error('GROWTH_VERSION_CONFLICT');
      const body = sessionStorage.concurrent ? '其他窗口保存的口播稿' : '【模拟脚本】\\n先从养薄荷讲起。';
      const first = {body, kind:'script', id:'first-script', version:1, status:'draft', sourceAvailable:true, contentAvailable:true};
      sessionStorage.bodies = JSON.stringify([first]);
      if (sessionStorage.concurrent) throw Error('GROWTH_VERSION_CONFLICT');
      return {id:first.id,version:first.version};
    });
    trpc.opc.saveContentManual = mutation(async input => {
      const rows = JSON.parse(sessionStorage.bodies || '[]');
      if (input.expectedVersion !== rows.length || input.sourceContentId !== (rows.at(-1)?.id || null)
        || input.status !== 'final' || (input.kind === 'script' && !rows.length)) throw Error();
      const saved = {...input,id:'body'+(rows.length+1),version:rows.length+1,sourceAvailable:true,contentAvailable:true};
      sessionStorage.bodies = JSON.stringify([...rows, saved]);
      return saved;
    });
  `);
  browser = await chromium.launch({ headless: true });
}, 60000);
afterAll(async () => { await browser?.close(); });

it.each([1440,1280])('saves a pre-existing work in its original canvas after the brand enables platforms (%i)', async width => {
  const { page, close, errors } = await openTab(browser, html, { summary, width });
  try {
    await page.addInitScript(() => { sessionStorage.managed='1'; sessionStorage.topic='如何种好薄荷'; sessionStorage.work='writing'; });
    await page.goto(ORIGIN + '/app/workspace?business=' + account + '&tab=works&platform=instagram&slot=first');
    const main=page.getByRole('main');
    await check(main).not.toContainText(/接手|练习/);
    const title=page.getByRole('textbox',{name:'标题', exact:true});
    await title.fill('旧作修改后');
    await page.getByRole('textbox',{name:'简介',exact:true}).fill('原画布继续写作');
    await page.getByRole('button',{name:'保存标题和简介'}).click();
    await check(main).toContainText('标题和简介已存为第 1 版');
    await page.reload();
    await page.getByRole('button', { name: '全部展开' }).click();
    await check(title).toHaveValue('旧作修改后');
    await check(main).not.toContainText(/接手|练习/);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it.each([360, 1440])('keeps a local edit through reload and conflict, and saves only after review (%i)', async width => {
  const { page, close, errors } = await openTab(browser, html, { summary, width });
  page.setDefaultTimeout(5000);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const input = (name: string) => page.getByRole('textbox', { name, exact: true });
  try {
    await page.goto(`${ORIGIN}/app/workspace?business=${account}&tab=topics&platform=instagram&slot=first`);
    const advice = async () => {
      await check(page.getByText('开头先展示成品')).toBeVisible();
      await check(page.getByText('观察指标 · 播放量')).toBeVisible();
      await check(page.getByText('Instagram · 《如何选好花盆》')).toBeVisible();
      await check(page.getByText(/^模拟$/)).toBeVisible();
      await check(button('查看来源复盘')).toBeVisible();
    };
    await advice();
    await check(page.getByText('薄荷新手')).toBeVisible();
    await check(page.getByText(/养护技巧能否带来收藏/)).toBeVisible();
    await input('定下选题').fill('薄荷分盆');
    await check(page.getByText(/账号核心受众 · 花园爱好者/)).toBeVisible();
    await check(page.getByText(/养护技巧能否带来收藏/)).toHaveCount(0);
    await button('就做这条').click({ timeout: 5000 });
    await check(page.getByRole('heading', { name:'薄荷分盆' })).toBeVisible();
    await advice();
    await check(button('包装')).toHaveAttribute('aria-expanded', 'true');
    await check(button('稿子')).toHaveAttribute('aria-expanded', 'false');
    await check(button('分镜')).toBeDisabled();
    await check(button('数字人口播')).toBeDisabled();
    await button('作品卡').click();
    await check(page.getByRole('dialog')).toContainText('薄荷分盆');
    await button('关闭').click();
    await button('依据和要求').click();
    await check(page.getByRole('dialog')).toContainText('已采用的计划');
    await page.keyboard.press('Escape');
    await check(button('用这条')).toHaveCount(10);
    if (process.env.WORKSPACE_V3_SHOTS) await page.screenshot({ path: process.env.WORKSPACE_V3_SHOTS + '/writing-pack-' + width + '.png' });
    // The next field can be reached in the same frame. A deferred focus must not steal its keystrokes.
    await button('用这条').first().evaluate(el => {
      (el as HTMLButtonElement).click();
      document.querySelector<HTMLTextAreaElement>('textarea[aria-label="简介"]')!.focus();
      return new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    });
    await check(input('简介')).toBeFocused();
    await page.keyboard.insertText('花盆也能种');
    await check(input('简介')).toHaveValue('花盆也能种');
    await check(input('标题')).toHaveValue('薄荷分盆');
    await button('保存标题和简介').click();
    await check(page.getByText('标题和简介已存为第 1 版。')).toBeVisible();
    await input('正文').fill('先从选盆开始');
    await check(button('稿子')).toHaveAttribute('aria-expanded', 'true');
    await page.getByRole('tab', { name: '成品预览' }).click();
    await check(page.getByRole('tabpanel')).toContainText('先从选盆开始');
    await check(page.getByRole('tabpanel')).toContainText('含未保存修改');
    if (process.env.WORKSPACE_V3_SHOTS) await page.screenshot({ path: process.env.WORKSPACE_V3_SHOTS + '/writing-preview-' + width + '.png' });
    await button('全部展开').click();
    await input('简介').fill('我的改动');
    await page.reload();
    await button('全部展开').click();
    await check(input('正文')).toHaveValue('先从选盆开始');
    await check(input('简介')).toHaveValue('我的改动');
    await page.evaluate(() => {
      const rows = JSON.parse(sessionStorage.copies);
      sessionStorage.copies = JSON.stringify([...rows, { ...rows[0], version: 2, title: '另一页的新标题', description: '另一页的改动' }]);
    });
    await button('保存标题和简介').click();
    await check(page.getByText('已有新版本', { exact: false })).toBeVisible();
    await check(input('简介')).toHaveValue('我的改动');
    await check(input('标题')).toHaveValue('另一页的新标题');
    await check(button('保存标题和简介')).toBeDisabled();
    await button('保留我的编辑，继续修改').click();
    await button('保存标题和简介').click();
    await check(page.getByText('标题和简介已存为第 3 版。')).toBeVisible();
    await button('保存正文').click();
    await check(button('下一步：模拟发布')).toBeEnabled();
    await page.reload();
    await button('全部展开').click();
    await check(input('正文')).toHaveValue('先从选盆开始');
    await check(input('标题')).toHaveValue('另一页的新标题');
    await check(button('下一步：模拟发布')).toBeEnabled();
    await button('历史版本').click();
    await button('上一版').click();
    await check(page.getByText('另一页的改动')).toBeVisible();
    await advice();
    await page.evaluate(() => { sessionStorage.deleted = '1'; });
    await page.reload();
    await check(page.getByText(/来源作品已删除/)).toBeVisible();
    await check(button('查看来源复盘')).toHaveCount(0);
    await check(page.getByText(/如何选好花盆/)).toHaveCount(0);
    expect(await page.locator('main').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 30000);

it('creates a YouTube video and blocks both missing first scripts and incompatible legacy works', async () => {
  const brand = summary.brands[0];
  const youtube = { ...brand, platforms: [{ ...brand.platforms[0], platform: 'youtube' }] };
  const { page, close, errors } = await openTab(browser, html, { summary: { source: 'live', brands: [youtube] } });
  page.setDefaultTimeout(5000);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await page.goto(`${ORIGIN}/app/workspace?business=${account}&tab=topics&platform=youtube&slot=first`);
    await check(page.getByText(/YouTube 只支持视频/)).toBeVisible();
    await button('就做这条').click();
    await button('全部展开').click();
    await check(page.getByText('YouTube · 自录视频 · 未附成片')).toBeVisible();
    await check(page.getByText(/还没有可追溯的口播首稿/)).toBeVisible();
    await check(page.getByLabel('正文')).toHaveCount(0);
    await check(button('生成模拟口播首稿')).toHaveCount(0);
    await page.getByLabel('标题', { exact: true }).fill('先写标题');
    await button('保存标题和简介').click();
    await check(page.getByText('标题和简介已存为第 1 版。')).toBeVisible();
    await check(button('下一步：模拟发布')).toHaveCount(0);
    await check(page.getByText('还缺口播首稿', { exact: true })).toBeVisible();
    await page.evaluate(() => { sessionStorage.wrongFormat = '1'; });
    await page.reload();
    await check(page.getByText(/当前作品格式不符/)).toBeVisible();
    await check(button('下一步：模拟发布')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 20000);

it('opens the originating platform and work from an all-platform topic', async () => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  page.setDefaultTimeout(5000);
  try {
    await page.goto(`${ORIGIN}/app/workspace?business=${account}&tab=topics&platform=all&slot=first`);
    await page.getByRole('button', { name: '查看来源复盘' }).click();
    await check(page.getByText('模拟 · Instagram · 如何选好花盆')).toBeVisible();
    const params = new URL(page.url()).searchParams;
    expect(params.get('platform')).toBe('instagram');
    expect(params.get('slot')).toBe('before');
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 15000);

it.each([false, true])('re-reads the first script and preserves the actual source on revision (competing tab %s)', async concurrent => {
  const brand = summary.brands[0];
  const youtube = { ...brand, platforms: [{ ...brand.platforms[0], platform: 'youtube' }] };
  const { page, close, errors } = await openTab(browser, html, { summary: { source: 'live', brands: [youtube] } });
  page.setDefaultTimeout(5000);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const body = page.getByLabel('正文', { exact: true });
  try {
    await page.addInitScript(other => {
      sessionStorage.allowed = '1';
      if (other) sessionStorage.concurrent = '1';
    }, concurrent);
    await page.goto(`${ORIGIN}/app/workspace?business=${account}&tab=topics&platform=youtube&slot=first`);
    await button('就做这条').click();
    await button('全部展开').click();
    await check(page.getByText(/用模板生成一版口播稿.*不扣积分/)).toBeVisible();
    await page.getByLabel('标题', { exact: true }).fill('薄荷养护');
    await page.getByLabel('简介', { exact: true }).fill('第一课');
    await check(button('下一步：模拟发布')).toHaveCount(0);
    await check(page.getByText('还缺口播首稿', { exact: true })).toBeVisible();
    await button('生成模拟口播首稿').evaluate((el: HTMLButtonElement) => { el.click(); el.click(); });
    await check(body).toHaveValue(concurrent ? '其他窗口保存的口播稿' : '【模拟脚本】\n先从养薄荷讲起。');
    await check(page.getByLabel('标题', { exact: true })).toHaveValue('薄荷养护');
    await check(button('生成模拟口播首稿')).toHaveCount(0);
    await check(button('下一步：模拟发布')).toHaveCount(0);
    await button('保存标题和简介').click();
    await check(page.getByText('标题和简介已存为第 1 版。')).toBeVisible();
    await body.fill('养薄荷，先从选盆讲起。');
    await button('保存正文').click();
    await check(button('下一步：模拟发布')).toBeEnabled();
    await page.reload();
    await button('全部展开').click();
    await check(body).toHaveValue('养薄荷，先从选盆讲起。');
    const script = page.locator('section[data-active]').filter({ has: button('稿子') });
    await check(script.getByText('模拟', { exact: true })).toHaveCount(concurrent ? 0 : 1);
    await check(button('生成模拟口播首稿')).toHaveCount(0);
    expect(await page.evaluate(() => sessionStorage.simulations)).toBe('1');
    expect(await page.evaluate(() => JSON.parse(sessionStorage.bodies)[1])).toMatchObject({
      kind: 'script', expectedVersion: 1, sourceContentId: 'first-script', version: 2,
    });
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 20000);

it.each(['previous','hidden','outside'])('saves version two in the original canvas from a daily task (%s)', async kind => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  try {
    await page.addInitScript(value => {
      sessionStorage.daily = value;
      sessionStorage.managed = '1';
      sessionStorage.topic = '今日旧稿';
      sessionStorage.work = 'writing';
      sessionStorage.copies = JSON.stringify([{id:'v1',version:1,title:'初稿',description:'第一版'}]);
    }, kind);
    await page.goto(ORIGIN + '/app/workspace?business=' + account + '&tab=topics&platform=all');
    await page.getByLabel('今天的安排').getByText('今日旧稿').click();
    await check(page).toHaveURL(new RegExp('slot=' + (kind === 'outside' ? 'work-writing' : kind)));
    await check(page.getByRole('button',{name:'全部展开'})).toBeVisible();
    await page.getByRole('button',{name:'全部展开'}).click();
    const title = page.getByRole('textbox',{name:'标题',exact:true});
    await check(title).toHaveValue('初稿');
    await title.fill('今日改稿');
    if (kind === 'outside') {
      await page.evaluate("window.refreshCapabilities({dayActorId:undefined,stamp:2})");
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await check(title).toHaveValue('今日改稿');
    }
    await page.getByRole('button',{name:'保存标题和简介'}).click();
    await check(page.getByRole('main')).toContainText('标题和简介已存为第 2 版');
    expect(await page.evaluate(() => JSON.parse(sessionStorage.copies)[1])).toMatchObject({
      workItemId:'writing',version:2,title:'今日改稿',
    });
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it.each([false, true])('keeps the original editor mounted when capabilities change from %s', async on => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  try {
    await page.addInitScript(value => {
      sessionStorage.topic = '旧作';
      sessionStorage.work = 'writing';
      if (value) sessionStorage.initialOn = sessionStorage.managed = '1';
    }, on);
    await page.goto(ORIGIN + '/app/workspace?business=' + account + '&tab=works&platform=instagram&slot=first');
    const title = page.getByRole('textbox',{name:'标题',exact:true});
    await title.fill('还没保存');
    const original = await title.elementHandle();
    const button = page.getByRole('button',{name:'日历草案'});
    await check(button).toHaveCount(on ? 1 : 0);
    const changes = on
      ? ['calendarReady:true', 'dayActorId:"u1"', 'dayActorId:"u1", calendarReady:true, independentWorks:undefined, slots:[]']
      : ['dayActorId:"u1"', 'calendarReady:true', 'independentWorks:[]'];
    for (const change of changes) {
      await page.evaluate('window.refreshCapabilities({' + change + ', stamp:2})');
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      expect(await original.evaluate(node => node.isConnected)).toBe(true);
      await check(title).toHaveValue('还没保存');
      await check(button).toHaveCount(on ? 1 : 0);
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('keeps a topic through a capability change, then follows the newly created work', async () => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  try {
    await page.goto(ORIGIN + '/app/workspace?business=' + account + '&tab=topics&platform=instagram&slot=first');
    const title = page.getByLabel('定下选题');
    await title.fill('薄荷分盆');
    await page.evaluate('window.refreshCapabilities({dayActorId:"u1",calendarReady:true,stamp:2})');
    await check(title).toHaveValue('薄荷分盆');
    await page.getByRole('button',{name:'就做这条'}).click();
    await check(page).toHaveURL(/tab=works/);
    await check(page.getByRole('heading',{name:'薄荷分盆'})).toBeVisible();
    await check(page.getByRole('button',{name:'日历草案'})).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it.each([undefined, false, true])('only offers drafts with explicit calendar readiness (%s)', async ready => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  try {
    await page.goto(ORIGIN + '/app/workspace?business=' + account + '&tab=schedule&platform=instagram');
    await check(page.getByLabel('发布排期表')).toBeVisible();
    await page.evaluate('window.refreshCapabilities({calendarReady:' + ready + '})');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await check(page.getByRole('button',{name:/ · 选作品$/})).toHaveCount(ready ? 1 : 0);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it.each([true,false])('handles a summary before the creation reply (left and returned: %s)', async left => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  try {
    await page.goto(ORIGIN + '/app/workspace?business=' + account + '&tab=topics&platform=instagram&slot=first');
    await page.getByLabel('定下选题').fill('薄荷分盆');
    await page.evaluate('window.holdStart = true');
    await page.getByRole('button',{name:'就做这条'}).click();
    await page.waitForFunction('!!window.finishStart');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await check(page).toHaveURL(/tab=topics/);
    if (left) {
      await page.getByRole('button',{name:'返回选题目录'}).click();
      await check(page).not.toHaveURL(/slot=first/);
      await page.goBack();
      await check(page).toHaveURL(/slot=first/);
    }
    await page.evaluate('window.finishStart()');
    if (left) {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await check(page).toHaveURL(/tab=topics.*slot=first/);
      await check(page.getByRole('button',{name:'打开作品',exact:true})).toBeVisible();
      expect(errors).toEqual([]);
      return;
    }
    await check(page).toHaveURL(/tab=works.*slot=first/);
    await check(page.getByRole('heading',{name:'薄荷分盆'})).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);
