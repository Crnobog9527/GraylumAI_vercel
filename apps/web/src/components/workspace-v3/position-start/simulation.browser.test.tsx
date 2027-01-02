/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab } from '../__tests__/workspace-test-harness';

import { confirmationMutation } from '../__tests__/position-confirmation';

const client = `
  import { useState, useSyncExternalStore } from 'react';
  const opts = new URL(location.href).searchParams;
  const account = {actor:'u1',localSimulation:true,simulationRegistration:'sim-blank-seven'};
  trpc.firstLoop = { access: { useQuery: () => ({
    ...answer(opts.has('denied') ? {actor:'u1'} : opts.has('foreign') ? {...account, actor:'u2'} : account),
    refetch: async () => answer(opts.has('revoked') ? null : account),
  }) } };
  const ids = {draftId:'test',projectId:'project',moduleId:'module',roundId:'round',sessionId:'session'};
  trpc.opc.businesses.useQuery = () => answer([{businessId:'brand', name:'陶艺账号', drafts:[ids]}]);
  const info = {}, states = {}, readers = new Set();
  const rows = [
    [['goal','目标','找第一批观众'],['topic','赛道与内容','手作'],['audience','人群','陶艺初学者']],
    [['platform','平台',opts.get('platformText') || 'YouTube'],['reference','对标','用户填写的对标']],
    [['limits','投入与限制','一周两小时'],['resources','已有条件','手机']]
  ];
  const steps = rows.map((row, i) => {
    const id = 'step-'+i;
    info[id] = {schema:row.map(([id,title]) => ({id,title,required:true})),
      values:Object.fromEntries(row.map(([key,_,value]) => [key,{value,status:'confirmed',nature:'fact'}]))};
    states[id] = {version:3+i,reviewVersion:i,valid:true,body:row.map(([_,title,value])=>title+'\\n'+value).join('\\n\\n')};
    return { id, title: '资料'+i };
  });
  if (opts.has('blank')) {
    delete info['step-1'].values.platform;
    if (opts.has('noReference')) delete info['step-1'].values.reference;
    states['step-1'].valid = false;
  }
  const workflow = { id:'sim-blank-seven', kind:'document', reportGeneration:opts.has('paid'), steps };
  let draft = {...ids,information:info,snapshot:{ state:'draft',workflow,steps:states }};
  const writes = window.writes = JSON.parse(sessionStorage.submitted || '[]');
  const destination = opts.has('recover') ? 'created' : 'brand';
  const published = {businessId:destination,name:'陶艺账号',drafts:[ids],currentSourceVersionId:'version'};
  const selection = () => {
    const raw = (info['step-1'].values.platform?.value || '').trim().toLowerCase();
    const chosen = raw.split(/[、,，·]/).map(name => name.trim());
    return chosen.every(id => ['instagram','tiktok','youtube','x'].includes(id)) ? chosen
      : /^youtube(?![a-z0-9])/.test(raw) ? ['youtube'] : [];
  };
  const summary = () => ({...window.testSummary, brands:[...window.testSummary.brands,
    {id:destination, name:'陶艺账号', platforms:selection().map(platform => ({
      platform, name:platform+'-12345678', handle:null, fans:null, weekNewFans:null, readOn:null
    })), works:[], asOf:'2026-12-27'}]});
  const landing = {
    user:{getUserProfile:{getData:()=>({id:'u1'})}},
    client:{workspaceV3:{summary:{query:async () => {
      if (opts.has('lostSummary') && !window.reconnected) throw Error('offline');
      return summary();
    }}},opc:{businesses:{query:async () => [published]},read:{query:async () => {
      if (opts.has('offline') && !window.retried) { window.retried=true; throw Error('offline'); }
      return draft;
    }}}},
    workspaceV3:{summary:{cancel:async()=>{},setData:(_, value) => {window.testSummary=value;}}},
    businesses:{cancel:async()=>{},setData:(_, rows) => {trpc.opc.businesses.useQuery=()=>answer(rows);}},
  };
  if (opts.get('business') === 'brand') {
    landing.workspaceV3.summary.setData(null, summary());
    draft = {...draft,snapshot:{...draft.snapshot,state:'published'},report:{available:true,id:'version'}};
    landing.businesses.setData(null,[published]);
  }
  const summaryRead = trpc.growth.summary.useQuery;
  trpc.growth.summary.useQuery = input => answer({...summaryRead(input).data,asOf:'2026-12-27T12:00:00Z'});

  trpc.opc.read = {useQuery: () => ({
    ...answer(useSyncExternalStore(fn => {readers.add(fn);return () => readers.delete(fn);}, () => draft)),
    refetch: async () => {
      window.positionReads = (window.positionReads || 0) + 1;
      if (opts.has('changed')) states['step-0'].version++;
      readers.forEach(fn => fn());
      return answer(draft);
    },
  })};
  trpc.useUtils = () => ({...landing,opc:{businesses:landing.businesses,read:{
    cancel:async () => {}, getData:() => draft,
    setData:(_, next) => { Object.assign(states,next.snapshot.steps); Object.assign(info,next.information); draft = next; readers.forEach(fn => fn()); },
  }}});
  ${confirmationMutation}
  trpc.opc.information={useMutation:()=>({mutateAsync: async input => {
    writes.push(input);
    const step = states[input.stepId];
    if (input.expectedVersion !== step.version) throw new Error('stale');
    step.version++;
    step.valid = false;
    info[input.stepId].values = input.values;
    draft = {...draft};
  }})};
  trpc.workbench={execute:{useMutation:()=>({mutateAsync: async input => {
    writes.push(input);
    if (opts.has('hold')) await new Promise(resolve => { window.finishPublish = resolve; });
    if (opts.has('expiredAtPublish')) throw Error('REPORT_MEMBERSHIP_REQUIRED');
    if (opts.has('retry') && writes.length === 1) throw new Error('unknown');
    sessionStorage.submitted = JSON.stringify(writes);
    draft = {...draft,simulationPlatforms:selection(),snapshot:{...draft.snapshot,state:'published'},report:{available:true,id:'version'}};
    return {accepted:true};
  }})}};
  if (opts.has('recover') || ['original', 'created'].includes(opts.get('business'))) {
    const go = opts.get('business') === 'created';
    const old = {businessId:'original', name:'原账号', drafts:[{draftId:'missing'}], currentSourceVersionId:'revoked'};
    const other = {businessId:'other', name:'其他账号', drafts:[{draftId:'untouched'}]};
    const made = {businessId:'created', name:'新账号', drafts:[ids], currentSourceVersionId:go?'version':null};
    let businesses = [old,other,...(go || sessionStorage.getItem('fixture-made') ? [made] : [])];
    if (go) {
      window.testSummary.brands.push({id:'created', name:'新账号', platforms:[], works:[], asOf:'2026-12-27'});
      draft = {...draft,snapshot:{...draft.snapshot,state:'published'},report:{available:true,id:'version'}};
    }
    trpc.user.getEntitlements.useQuery=()=>answer({level:opts.has('expired')?'free':'gold'});
    trpc.opc.library={useQuery:()=>answer({businesses:[{...made, sourceVersionId:'version', accounts:[]}]})};
    trpc.opc.attachDraftAccount={useMutation:()=>({})};
    if (opts.has('accessFailure')) {
      trpc.firstLoop.access.useQuery=()=>{
        const [phase, update] = useState(window.granted ? 'ok' : 'error');
        window.finishAccess=()=>{window.granted=true;update('ok');};
        return {...answer(phase==='ok'?account:undefined), isFetchedAfterMount:true, isPending:phase==='pending',
          isError:phase==='error', refetch:()=>update('pending')};
      };
      trpc.opc.catalog.useQuery=()=>answer([{id:'positioning'}]);
    }
    const readDraft=trpc.opc.read.useQuery;
    trpc.opc.read.useQuery=({draftId})=>{
      if(draftId==='test') return readDraft();
      const busy=useSyncExternalStore(fn=>{readers.add(fn);return ()=>readers.delete(fn);},()=>!!window.checking);
      window.checkMissing=value=>{window.checking=value; readers.forEach(fn=>fn());};
      return {isFetchedAfterMount:true,isPending:busy,isError:!busy,error:busy?null:{data:{code:'NOT_FOUND',httpStatus:404}}};
    };
    // Notify the owner of the shared query after a child creates a replacement draft.
    trpc.opc.businesses.useQuery = () => {
      const [list, setList] = useState(businesses);
      return {...answer(list), refetch: async () => { setList(businesses); return answer(businesses); }};
    };
    trpc.opc.start.useMutation = () => ({mutateAsync: async input => {
      writes.push(input);
      sessionStorage.setItem('fixture-made', 'yes');
      businesses=[...businesses,made];
      return {draftId:ids.draftId,businessId:made.businessId};
    }});
  }
`;

let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(client);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });

async function load(flag: string) {
  const tab = await openTab(browser, html, { summary: { source: 'live', brands: [] } });
  await tab.page.route('**/api/turn/report*', route => route.fulfill({ json: {report: null} }));
  await tab.page.goto('https://staging.example.test/app/workspace?' + flag);
  if (flag === 'denied' || flag === 'foreign') {
    await ui(tab.page.getByText('当前账号没有模拟报告权限。')).toBeVisible();
    return tab;
  }
  await ui(tab.page.getByLabel('人群')).toHaveValue('陶艺初学者');
  return tab;
}
const writes = (page: Page) => page.evaluate(() => (window as unknown as {writes: unknown[]}).writes);

async function nextToReport(page: Page) {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await ui(button('确认定稿')).toHaveCount(0);
  await button('查看定位与执行方案').click();
  await ui(button('确认定稿')).toHaveCount(0);
  await button('查看完整报告').click();
  await ui(button('确认定稿')).toBeVisible();
}

const railTitles = ['说说你的情况', '看能不能赚到钱、学谁', '定下账号怎么做', '看完整报告', '定稿'];
async function expectPrimary(page: Page, name: string) {
  const coach = page.getByLabel('定位教练');
  await ui(coach.getByRole('button', { name, exact:true })).toHaveCSS('background-color', 'rgb(38, 38, 38)');
  expect(await coach.getByRole('button').evaluateAll(buttons =>
    buttons.filter(button => getComputedStyle(button).backgroundColor === 'rgb(38, 38, 38)').length)).toBe(1);
}

it('gates confirmation by the active card even with every card expanded', async () => {
  const { page, close, errors } = await load('review');
  try {
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const card = (name: string) => page.getByRole('button', { name: new RegExp('^' + name) });
    const rail = page.getByLabel('定位进度');
    await button('预览定位').click();
    await button('全部展开').click();
    await ui(page.getByRole('heading', { name: '30 秒看懂' })).toBeVisible();
    await ui(button('确认定稿')).toHaveCount(0);
    for (const [step, name] of [[4,'完整报告'],[1,'了解你'],[4,'完整报告'],[3,'定位与执行方案'],[4,'完整报告'],[2,'诊断与平台对标']] as const) {
      await card(name).click();
      await ui(rail.getByRole('listitem')).toHaveText(railTitles);
      await ui(rail.locator('[aria-current=step]')).toContainText(railTitles[step - 1]!);
      await expectPrimary(page, step === 4 ? '确认定稿' : '返回当前步骤');
      await ui(page.getByLabel('定位教练')).toContainText(step + ' / 5');
      await ui(rail).toContainText('3 / 5');
      await ui(rail.locator('[data-done=true]')).toHaveCount(3);
      await ui(button('确认定稿')).toHaveCount(step === 4 ? 1 : 0);
      await ui(button('返回当前步骤')).toHaveCount(step === 4 ? 0 : 1);
      await ui(button('退出预览')).toBeEnabled();
    }
    await button('查看定位与执行方案').click();
    await button('回到第一步修改').click();
    await ui(page.getByRole('textbox', { name: '目标', exact: true })).toBeEditable();
    await ui(page.getByRole('textbox', { name: '回答教练' })).toBeFocused();
    await button('取消修改').click();
    await button('预览定位').click();
    await ui(rail).toContainText('1 / 5');
    await ui(rail.locator('[data-done=true]')).toHaveCount(1);
    await ui(page.getByLabel('定位教练')).toContainText('2 / 5');
    await ui(button('确认定稿')).toHaveCount(0);
    expect(await writes(page)).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('can publish exactly once by keyboard without unfolding the report text', async () => {
  const { page, close, errors } = await load('review');
  try {
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    for (const name of ['预览定位', '查看定位与执行方案', '查看完整报告', '确认定稿']) {
      await button(name).press('Enter');
    }
    await ui(button('再看看')).toBeFocused();
    await page.keyboard.press('Tab');
    await ui(button('确定定稿')).toBeFocused();
    await page.keyboard.press('Enter');
    await ui(button('确认目标，预览计划')).toBeVisible();
    expect(await writes(page)).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it.each(['retry', 'offline'])('previews, cancels and retries one versioned publish after a failed write or read (%s)', async flag => {
  const { page, close, errors } = await load(flag);
  try {
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('预览定位').click();
    await ui(page.getByText('定位诊断')).toBeVisible();
    await ui(page.getByText(/模拟/)).toBeVisible();
    await ui(page.getByText(/先在 YouTube/)).toContainText('陶艺初学者');
    await button('退出预览').click();
    expect(await writes(page)).toEqual([]);
    await button('预览定位').click();
    await nextToReport(page);
    await button('确认定稿').click();
    const dialog = page.getByRole('dialog', { name: '定稿这份报告？' });
    await ui(dialog).toContainText('存进资料库，之后的选题都按它来');
    await ui(dialog).toContainText('第一个月先按 YouTube 安排');
    await button('确定定稿').click();
    if (flag === 'retry') {
      await ui(dialog.getByRole('alert')).toHaveText('暂时没确认到结果。再点一次「确定定稿」，不会重复。');
      await ui(button('确定定稿')).toBeFocused();
      await button('确定定稿').click();
    } else {
      await ui(page.getByRole('alert')).toContainText('已定稿');
      await button('重试').click();
    }
    await ui(button('确认目标，预览计划')).toBeVisible();
    await ui(page.getByText('模拟')).toBeVisible();
    await ui(page.getByText('手作 · YouTube')).toBeVisible();
    const progress = page.getByLabel('定位进度');
    await ui(progress).toContainText('4 / 5');
    await ui(progress.locator('[data-done=true]')).toHaveCount(4);
    await ui(progress.locator('[aria-current=step]')).toHaveText('定稿');
    await ui(page.locator('[data-phase=active] b').first()).toHaveText('第一个月');
    const sent = await writes(page);
    expect(sent).toHaveLength(flag === 'retry' ? 2 : 1);
    if (flag === 'retry') expect(sent[1]).toEqual(sent[0]);
    expect(sent[0]).toEqual({ action:'publish', projectId:'project', roundId:'round', requestId: expect.any(String),
      expectedSteps:{'step-0':{version:3,reviewVersion:0}, 'step-1':{version:4,reviewVersion:1}, 'step-2':{version:5,reviewVersion:2}} });
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('keeps a published report in the same document and retries only the failed goal reads', async () => {
  const { page, close, errors } = await load('lostSummary');
  try {
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
    await click('预览定位');
    await nextToReport(page);
    await click('确认定稿');
    await click('确定定稿');
    await ui(page.getByRole('alert')).toContainText('已定稿，暂时无法打开首月目标');
    await page.evaluate('window.reconnected = true');
    await click('重试');
    await ui(page.getByRole('button', { name: '确认目标，预览计划' })).toBeVisible();
    expect(await page.evaluate('window.reconnected')).toBe(true);
    expect(await writes(page)).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it.each(['paid','denied','foreign'])('never offers the local action for %s', async flag => {
  const { page, close, errors } = await load(flag);
  try {
    await ui(page.getByRole('button', { name:'预览定位' })).toHaveCount(0);
    expect(await writes(page)).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 12000);

it.each(['changed','revoked'])('refuses to publish when the pre-write check sees %s', async flag => {
  const { page, close, errors } = await load(flag);
  try {
    await page.getByRole('button', {name:'预览定位'}).click();
    await nextToReport(page);
    await page.getByRole('button', {name:'确认定稿'}).click();
    await page.getByRole('button', { name: '确定定稿' }).click();
    await ui(page.getByRole('alert')).toBeVisible();
    expect(await writes(page)).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 12000);

it('opens the local summary before the full text and returns to the diagnostic without publishing', async () => {
  const { page, close, errors } = await load('review');
  try {
    await page.evaluate(() => window.addEventListener('workspace-position-step', event => {
      document.body.dataset.position = String((event as CustomEvent).detail?.current);
    }));
    await page.getByRole('button', { name: '预览定位' }).click();
    await ui(page.locator('body')).toHaveAttribute('data-position', '2');
    const rail = page.getByLabel('定位进度');
    await ui(rail).toContainText('1 / 5');
    await ui(rail.locator('[data-done=true]')).toHaveCount(1);
    await ui(page.getByLabel('定位教练')).toContainText('2 / 5');
    expect((await page.getByRole('main').boundingBox())!.width).toBeGreaterThan(700);
    const back = page.getByRole('button', {name:'返回当前步骤'});
    await ui(back).toHaveCount(0);
    await expectPrimary(page, '查看定位与执行方案');
    await page.getByRole('button', { name: '查看定位与执行方案', exact:true }).click();
    await ui(page.locator('body')).toHaveAttribute('data-position', '3');
    await ui(rail).toContainText('2 / 5');
    await ui(rail.locator('[data-done=true]')).toHaveCount(2);
    await ui(page.getByLabel('定位教练')).toContainText('3 / 5');
    await ui(back).toHaveCount(0);
    await page.getByRole('button', {name:/^诊断与平台对标/}).click();
    await back.press('Enter');
    await ui(page.locator('body')).toHaveAttribute('data-position', '3');
    await expectPrimary(page, '查看完整报告');
    await page.getByRole('button', { name: '查看完整报告', exact:true }).click();
    await ui(page.getByRole('heading', {name:'30 秒看懂'})).toBeVisible();
    await ui(page.locator('body')).toHaveAttribute('data-position', '4');
    await ui(rail).toContainText('3 / 5');
    await ui(rail.locator('[data-done=true]')).toHaveCount(3);
    await ui(page.getByLabel('定位教练')).toContainText('4 / 5');
    await ui(page.getByText('手作 · YouTube')).toBeVisible();
    await page.getByText('目录与完整报告', {exact:true}).click();
    await ui(page.getByText('用户填写的对标', {exact:true})).toBeVisible();
    await ui(back).toHaveCount(0);
    await page.getByRole('button', {name:/^诊断与平台对标/}).click();
    await ui(page.getByRole('heading', {name:'定位诊断'})).toBeVisible();
    await ui(rail).toContainText('3 / 5');
    await ui(rail.locator('[data-done=true]')).toHaveCount(3);
    await ui(page.getByLabel('定位教练')).toContainText('2 / 5');
    await back.click();
    await ui(back).toHaveCount(0);
    await ui(page.locator('body')).toHaveAttribute('data-position', '4');
    await ui(page.getByRole('button', {name:'确认定稿'})).toBeVisible();
    await page.getByRole('button', {name:'退出预览'}).click();
    await ui(page.locator('body')).toHaveAttribute('data-position', '1');
    expect(await writes(page)).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

async function recovery(flag = '') {
  const brand = (id: string, name: string) => ({id, name, platforms: [], works: [], asOf: '2026-12-27'});
  const brands = [brand('original', '原账号')];
  if (flag !== 'single') brands.push(brand('other', '其他账号'));
  const tab = await openTab(browser, html, { summary: { source: 'live', brands } });
  await tab.page.goto('https://staging.example.test/app/workspace?business=original&tab=goals&recover&' + flag);
  return tab;
}

it('opens the account switcher and starts a separate draft without adopting a different pending one', async () => {
  const { page, close, errors } = await recovery();
  try {
    const main = page.getByRole('main');
    await ui(main).not.toContainText('本次目标没有保存');    await ui(main.getByText('定稿后，安排第一个月的目标和计划')).toBeHidden();
    await ui(main).toContainText('原来的作品和计划还在原账号里，没有改动');
    await ui(main).toContainText('会另建一个账号，原来的作品和计划不会搬过去');
    await ui(main.getByRole('button', { name: '重试' })).toHaveCount(0);
    await main.getByRole('button', { name: '切换账号' }).click();
    const sheet = page.getByRole('dialog', { name: '切换账号' });
    await ui(sheet.getByText('其他账号')).toBeVisible();
    await page.keyboard.press('Escape');
    await ui(sheet).toHaveCount(0);
    await main.getByRole('button', { name: '重新做一份定位' }).click();
    await ui(page.getByLabel('人群')).toHaveValue('陶艺初学者');
    const [start] = await writes(page);
    expect(start).toMatchObject({ registration: 'sim-blank-seven', mode: 'manual' });
    expect(start).not.toHaveProperty('businessId');
    await main.getByRole('button', { name: '预览定位' }).click();
    await nextToReport(page);
    await main.getByRole('button', { name: '确认定稿' }).click();
    await page.getByRole('button', { name: '确定定稿' }).click();
    await ui(page).toHaveURL('https://staging.example.test/app/workspace?business=created&tab=goals&platform=all');
    await ui(main.getByRole('button', {name:'确认目标，预览计划'})).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

it('resumes only the replacement draft across tab changes and reload without another start', async () => {
  const { page, close, errors } = await recovery('single');
  try {
    const main = page.getByRole('main');
    const start = main.getByRole('button', { name: '重新做一份定位' });
    await start.click();
    await ui(page.getByLabel('人群')).toHaveValue('陶艺初学者');
    const tabs = page.getByRole('navigation', { name: '账号页面' }).getByRole('link');
    await tabs.nth(1).click();
    await ui(page.getByLabel('人群')).toHaveCount(0);
    await tabs.first().click();
    await ui(page.getByLabel('人群')).toHaveValue('陶艺初学者');
    expect(await writes(page)).toHaveLength(1);
    const input = await page.getByLabel('人群').elementHandle();
    for (const checking of [true, false]) {
      await page.evaluate('window.checkMissing(' + checking + ')');
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
      expect(await input!.evaluate(node => node.isConnected)).toBe(true);
    }
    await page.reload();
    await ui(page.getByLabel('人群')).toHaveValue('陶艺初学者');
    await ui(start).toHaveCount(0);
    expect(await writes(page)).toHaveLength(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('omits switching for a single brand and cannot restart after expiry', async () => {
  for (const flag of ['single', 'expired']) {
    const { page, close, errors } = await recovery(flag);
    try {
      const main = page.getByRole('main');
      if (flag === 'single') {
        await ui(main.getByRole('button', { name: '重新做一份定位' })).toBeVisible();
        await ui(main.getByRole('button', { name: '切换账号' })).toHaveCount(0);
      } else {
        await ui(main.getByText('梳理账号定位')).toBeVisible();
        await ui(main.getByRole('button', { name: /重新做一份定位|建立定位草稿/ })).toHaveCount(0);
      }
      expect(await writes(page)).toEqual([]);
      expect(errors).toEqual([]);
    } finally { await close(); }
  }
}, 15000);

it('never offers the regular template during a simulation permission retry', async () => {
  const { page, close, errors } = await recovery('accessFailure');
  try {
    const main = page.getByRole('main');
    await main.getByRole('button', { name: '重新核对定位权限' }).click();
    await ui(main).toContainText('正在核对定位权限');
    await ui(main.getByText('正在核对定位权限…')).toHaveCSS('padding', '16px');
    const start = main.getByRole('button', { name: '重新做一份定位' });
    await ui(start).toHaveCount(0);
    expect(await writes(page)).toEqual([]);
    await page.evaluate('window.finishAccess()');
    await start.click();
    await ui(page.getByLabel('人群')).toHaveValue('陶艺初学者');
    expect(await writes(page)).toMatchObject([{ registration: 'sim-blank-seven' }]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it.each(['TikTokAds', 'YouTubeKids', 'YouTube2', '主平台 YouTube', '油管'])(
  'keeps %s editable before publishing and accepts a corrected YouTube entry', async platform => {
  const { page, close, errors } = await load('platformText=' + encodeURIComponent(platform));
  try {
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await ui(page.getByRole('alert')).toContainText('请从 Instagram、TikTok、YouTube 和 X 中重新选择平台');
    await ui(button('预览定位')).toBeDisabled();
    await ui(button('确认定稿')).toHaveCount(0);
    await button('修改平台').click();
    const field = button('平台');
    await ui(field).toContainText(platform);
    await ui(button('Instagram')).toBeFocused();
    await button('YouTube').press('Enter');
    await ui(field).toContainText(platform);
    await button('就这些').click();
    await ui(field).toContainText('YouTube');
    expect(await writes(page)).toEqual([]);
    // Reopen the corrected, confirmed draft.
    await page.goto('https://staging.example.test/app/workspace?platformText=' + encodeURIComponent('YouTube，主要发教程'));
    await ui(field).toContainText('YouTube，主要发教程');
    await button('预览定位').click();
    await ui(page.getByText(/使用已确认的资料，不扣积分/)).toBeVisible();
    await nextToReport(page);
    await button('确认定稿').click();
    await button('确定定稿').click();
    await ui(button('确认目标，预览计划')).toBeVisible();
    expect(await writes(page)).toMatchObject([{ action: 'publish' }]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('closes only the confirmation and restores focus on cancel, Escape or backdrop, then locks while publishing', async () => {
  const { page, close, errors } = await load('hold');
  try {
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const dialog = page.getByRole('dialog', { name: '定稿这份报告？' });
    await button('预览定位').click();
    await nextToReport(page);
    const backdrop = () => page.locator('body > div[data-state=open]:not([role])').click({ position: { x: 10, y: 10 } });
    const cancel = () => button('再看看').click();
    const escape = () => page.keyboard.press('Escape');
    for (const dismiss of [cancel, escape, backdrop]) {
      await button('确认定稿').click();
      await ui(button('再看看')).toBeFocused();
      await dismiss();
      await ui(dialog, dismiss.name).toHaveCount(0);
      await ui(button('确认定稿')).toBeFocused();
      expect(await writes(page)).toEqual([]);
    }
    await button('确认定稿').click();
    await button('确定定稿').dblclick();
    await ui(button('正在核对…')).toBeDisabled();
    await ui(button('再看看')).toBeDisabled();
    await page.keyboard.press('Escape');
    await backdrop();
    await ui(dialog).toBeVisible();
    expect(await writes(page)).toHaveLength(1);
    await page.evaluate('window.finishPublish()');
    await ui(button('确认目标，预览计划')).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('selects a single platform with the keyboard and saves through the existing versioned step', async () => {
  const { page, close, errors } = await load('blank');
  try {
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const coach = page.getByLabel('定位教练');
    await ui(page.getByRole('textbox', { name: '平台', exact: true })).toHaveCount(0);
    await button('平台').press('Enter');
    await ui(button('Instagram')).toBeFocused();
    await ui(coach).toContainText('打算先在哪些平台做？');
    await ui(coach).toContainText('可以多选');
    await ui(coach.getByLabel('回答教练')).toHaveCount(0);
    const choices = coach.getByRole('group');
    await ui(choices.getByRole('button')).toHaveText(['Instagram', 'TikTok', 'YouTube', 'X']);
    for (const name of ['Instagram', 'TikTok', 'X']) {
      await ui(button(name)).toBeEnabled();
      await ui(button(name)).toHaveAttribute('aria-pressed', 'false');
    }
    await ui(button('就这些')).toBeDisabled();
    await button('YouTube').press('Space');
    await ui(button('YouTube')).toHaveAttribute('aria-pressed', 'true');
    await ui(button('平台')).not.toContainText('YouTube');
    await ui(button('保存这一步')).toHaveCount(0);
    await page.keyboard.press('Tab');
    await ui(button('X')).toBeFocused();
    await page.keyboard.press('Tab');
    await ui(button('就这些')).toBeFocused();
    await page.keyboard.press('Enter');
    await ui(button('平台')).toContainText('YouTube');
    await ui(coach.locator(':scope > div:empty')).toHaveCount(0);
    await ui(button('确认这一步')).toBeFocused();
    await ui(button('保存这一步')).toHaveCount(0);
    expect(await writes(page)).toEqual([]);
    await button('确认这一步').click();
    await ui(button('预览定位')).toBeEnabled();
    expect(await writes(page)).toMatchObject([
      { stepId:'step-1', expectedVersion:4, expectedReviewVersion:1,
        values:{platform:{value:'YouTube',status:'confirmed'},reference:{value:'用户填写的对标'}} },
    ]);
    expect(await page.evaluate(() => (window as unknown as {positionReads?:number}).positionReads ?? 0)).toBe(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('keeps the selected style on hover and moves to the next blank after accepting', async () => {
  const { page, close, errors } = await load('blank&noReference');
  try {
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('TikTok').hover();
    await ui(button('TikTok')).toHaveCSS('border-top-color', 'rgb(141, 136, 128)');
    await ui(button('TikTok')).toBeEnabled();
    await button('YouTube').click();
    await ui(button('YouTube')).toHaveCSS('border-top-color', 'rgb(199, 163, 87)');
    await ui(button('YouTube')).toHaveCSS('background-color', 'rgb(255, 242, 205)');
    await button('就这些').click();
    await ui(page.getByLabel('回答教练')).toBeFocused();
    await page.getByLabel('回答教练').fill('教学频道');
    await ui(page.getByLabel('对标', { exact: true })).toHaveValue('教学频道');
    await ui(button('平台')).toContainText('YouTube');
    expect(await writes(page)).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it.each(['TikTok', 'YouTube，主要发教程', '其他平台'])('preserves imported %s until an explicit correction and checks eligibility', async platform => {
  const { page, close, errors } = await load('blank');
  try {
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('我已有定位').click();
    await page.getByLabel('已有定位内容').fill('平台：' + platform);
    await button('填入这一步').click();
    await ui(button('平台')).toContainText(platform);
    await button('确认这一步').click();
    await ui(page.getByText('这一步已确认。')).toBeVisible();
    await ui(button('平台')).toContainText(platform);
    if (platform === '其他平台') {
      await ui(button('预览定位')).toBeDisabled();
      await button('修改平台').click();
      await ui(button('Instagram')).toBeFocused();
    } else {
      await ui(button('预览定位')).toBeEnabled();
      await button('平台').click();
      await ui(button('Instagram')).toBeFocused();
    }
    expect(await writes(page)).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('keeps the selected order through review and opens both goals without a separate enable step', async () => {
  const { page, close, errors } = await load('blank');
  try {
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('平台').click();
    await button('X').click();
    await button('X').click();
    await ui(button('就这些')).toBeDisabled();
    for (const name of ['Instagram', 'TikTok', 'X', 'TikTok']) await button(name).click();
    await ui(button('平台')).not.toContainText('Instagram');
    await button('就这些').click();
    await ui(button('平台')).toContainText('Instagram、X');
    await button('确认这一步').click();
    await button('预览定位').click();
    await nextToReport(page);
    await button('确认定稿').click();
    await ui(page.getByRole('dialog')).toContainText('第一个月先按 Instagram、X 安排');
    await button('确定定稿').click();
    await ui(page.getByLabel('Instagram 四周播放目标')).toHaveValue('6000');
    await ui(page.getByLabel('X 四周展示目标')).toHaveValue('1800');
    await ui(button('核对平台定位')).toHaveCount(0);
    expect(await writes(page)).toMatchObject([{values:{platform:{value:'Instagram、X'}}},{action:'publish'}]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('uses both platforms for a new YouTube-first selection', async () => {
  const { page, close, errors } = await load('platformText=' + encodeURIComponent('YouTube、X'));
  try {
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('预览定位').click();
    await nextToReport(page);
    await button('确认定稿').click();
    await button('确定定稿').click();
    await ui(page.getByLabel('YouTube 四周播放目标')).toBeVisible();
    await ui(page.getByLabel('X 四周展示目标')).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('distinguishes membership refusal during publish from an unknown response', async () => {
  const { page, close, errors } = await load('expiredAtPublish');
  try {
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('预览定位').click();
    await nextToReport(page);
    await button('确认定稿').click();
    await button('确定定稿').click();
    await ui(page.getByRole('dialog')).toContainText('本次未定稿。请核对会员资格后再试。');
    await ui(button('确认目标，预览计划')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);
