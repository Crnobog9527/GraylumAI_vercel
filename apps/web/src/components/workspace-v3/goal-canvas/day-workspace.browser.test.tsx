/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

const businessId = 'fb5c6059-1d9d-4386-a513-9a29b7ab79e8';
const summary = { source: 'live', brands: [{ id: businessId, name: '陶艺', asOf: '2026-12-27', works: [],
  platforms: ['instagram','youtube'].map(platform => ({ platform, name: '陶艺', fans: 300, weekNewFans: null, handle: null, readOn: null })) }] };
const client = `
  const businessId = '${businessId}', day = '2026-12-27', slotId = '40000000-0000-4000-a000-000000000000';
  const status = window.dayDemo = { calls: [], gone: '' };
  const facts = { businessId, today: day, asOf: day + 'T06:00:00Z', goals: [], tries: [], lessons: [],
    connections: [], publications: [], waiting: [], undated: [], days: [], daysFrom: day,
    stage:{id:'20000000-0000-4000-a000-000000000000',revision:1,planRevision:1,number:1,startsOn:day,timeZone:'UTC'},
    slots: [{ id:slotId, title:'选一只杯子', plannedOn:day, state:'open', direction:'陶艺', revision:1,
      platforms:['instagram'], workItemId:null }] };
  if (!location.search.includes('off')) facts.dayActorId = 'u1';
  if (location.search.includes('expired')) trpc.user.getEntitlements.useQuery = () => answer({level:'free'});
  trpc.growth.summary.useQuery = () => answer(facts);
  for (const op of ['startWork','saveSlots','acceptGoals']) trpc.growth[op] = {useMutation:()=>({})};
  const tasks = [
    ['failed','publish','窑温过高'],['paused','publish','补一版釉色'],['open','start','选一只杯子'],
    ['done','final','已定稿'],['unknown','publish','测试回执']
  ].map(([status,node,label],i)=>({ status,node,label, simulated:i===4, platforms:[i===3?'youtube':'instagram'],
    taskKey:'row'+i, revision:1, auto:'P1', reason:'soon', manual:sessionStorage['row'+i]||null, remaining:3,
    slotId:i===2?slotId:null, workId:i===2?null:'50000000-0000-4000-a000-00000000000'+i,
    publicationId:node==='publish'?crypto.randomUUID():null, stageId:facts.stage.id, dueOn:null,
    occurredAt:i===3?day+'T05:30:00Z':null }));
  trpc.useUtils = () => ({client:{growth:{
    today:{query:async () => {
      if (status.gone==='brand'||status.gone==='actor') throw Error('GROWTH_NOT_FOUND');
      const rows=tasks.filter((_,i)=>!(i===0 && status.gone) && !(i===1 && status.gone==='connection'));
      const totals=[rows.length-1,1];
      return {businessId,day,zone:'UTC',recorded:true,global:totals,selected:totals,simulated:[1,0],tasks:rows};
    }},
    dayReceipt:{query:async p=>{
      status.calls.push('receipt');
      if (p.requestId!==sessionStorage.lost || p.businessId!==businessId) throw Error('GROWTH_NOT_FOUND');
      if (sessionStorage.interrupted) return null;
      return {op:'priority',day,revision:2};
    }},
    dayApply:{mutate:async p=>{
      status.calls.push(p.op);
      if(p.op==='sync' && sessionStorage.interrupted==='start'){
        sessionStorage.interrupted='lost';
        sessionStorage.lost=p.requestId;
        throw Error('offline');
      }
      if(p.op==='sync')return {op:p.op,day};
      const task=tasks.find(t=>t.taskKey===p.taskKey);
      if(p.revision!==task.revision)throw Error('GROWTH_VERSION_CONFLICT');
      sessionStorage[p.taskKey]=p.level||'';
      task.manual=p.level;
      if (status.lose) { sessionStorage.lost=p.requestId; throw Error('offline'); }
      return {op:p.op,day,revision:++task.revision};
    }}
  }}});
`;
let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(client);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });
const base = ORIGIN + '/app/workspace';

it('shares one sync between the rail and goals, filters both and opens the exact task without credit for visiting', async () => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  try {
    await page.goto(base);
    const rail = page.getByLabel('账号和平台').getByLabel('今天的安排');
    const daily = page.getByRole('region', { name: '今日任务' });
    await ui(daily).toContainText('全部平台已完成 1 / 4');
    await ui(rail).toContainText('1 / 4');
    await ui(rail).toContainText('模拟已完成 0 / 1');
    await ui(daily.locator('li').first()).toContainText('发布失败');
    await ui(daily.locator('li').nth(1)).toContainText('改版暂停');
    await ui(daily).toContainText('自动 P1 · 三天内提醒');
    expect(await page.evaluate('dayDemo.calls')).toEqual(['sync']);
    const level = daily.getByLabel('选一只杯子优先级');
    for (const value of ['P0','P1','P2','']) {
      await level.selectOption(value);
      await ui(level).toHaveValue(value);
      await page.reload();
      await ui(level).toHaveValue(value);
      await ui(rail).toContainText('1 / 4');
    }
    await page.goto(base + '?platform=instagram');
    await ui(daily).toContainText('全部平台已完成 1 / 4');
    await ui(daily).toContainText('Instagram 已完成 0 / 3');
    await ui(rail).toContainText('Instagram');
    await ui(rail).toContainText('0 / 3');
    await rail.getByText('选一只杯子').click();
    await ui(page).toHaveURL(/tab=topics.*slot=40000000-/);
    await ui(page.getByText('选题画布', {exact:true})).toBeVisible();
    await ui(rail).toContainText('0 / 3');
    expect(await page.locator('#stopped').count()).toBe(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 45000);

it('drops withdrawn work, connection and inaccessible brand or account data from both surfaces', async () => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  try {
    await page.goto(base);
    const daily = page.getByRole('region', {name:'今日任务'});
    const rail = page.getByLabel('账号和平台').getByLabel('今天的安排');
    await ui(daily).toContainText('窑温过高');
    for (const [gone, text] of [['work','1 / 3'], ['connection','1 / 2'], ['brand','任务已变化'], ['actor','任务已变化']]) {
      await page.evaluate('dayDemo.gone="' + gone + '"');
      await daily.getByRole('button', {name:'刷新'}).click();
      for (const surface of [daily, rail]) {
        await ui(surface).toContainText(text);
        await ui(surface).not.toContainText('窑温过高');
        if (gone !== 'work') await ui(surface).not.toContainText('补一版釉色');
        if (text === '任务已变化') await ui(surface).not.toContainText('选一只杯子');
      }
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('keeps expired members read only and falls back to the original rail when off', async () => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  try {
    await page.goto(base+'?expired');
    const daily = page.getByRole('region', {name:'今日任务'});
    await ui(daily).toContainText('1 / 4');
    await ui(daily.locator('select')).toHaveCount(0);
    expect(await page.evaluate('dayDemo.calls')).toEqual([]);
    await page.goto(base+'?off');
    await ui(page.getByLabel('账号和平台').getByLabel('今天的安排')).toContainText('0 / 1');
    await ui(daily).toHaveCount(0);
    expect(await page.evaluate('dayDemo.calls')).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('settles a lost priority response by the original request on reload before syncing', async () => {
  const { page, close, errors } = await openTab(browser, html, { width: 1280, summary });
  try {
    await page.goto(base);
    const daily = page.getByRole('region', {name:'今日任务'});
    const level = daily.getByLabel('窑温过高优先级');
    await ui(level).toBeEnabled();
    await page.evaluate('dayDemo.lose=true');
    await level.selectOption('P2');
    await ui(daily).toContainText('还没确认');
    await page.reload();
    await ui(level).toHaveValue('P2');
    await ui(daily.locator('li').first()).toContainText('发布失败');
    expect(await page.evaluate('dayDemo.calls')).toEqual(['receipt','sync']);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('resumes syncing after navigation interrupted a background sync before it reached the server', async () => {
  const { page, close, errors } = await openTab(browser, html, { width: 1280, summary });
  try {
    await page.addInitScript(() => { sessionStorage.interrupted ??= 'start'; });
    await page.goto(base);
    const daily = page.getByRole('region', {name:'今日任务'});
    await ui(daily).toContainText('还没确认');
    await page.reload();
    await ui(daily).toHaveAttribute('aria-busy', 'false');
    expect(await page.evaluate('dayDemo.calls')).toEqual(['receipt','sync']);
    await ui(daily.getByLabel('窑温过高优先级')).toBeEnabled();
    expect(errors).toEqual([]);
  } finally { await close(); }
});
