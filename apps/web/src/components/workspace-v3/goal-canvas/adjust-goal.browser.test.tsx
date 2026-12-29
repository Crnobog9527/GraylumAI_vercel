/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { writeFileSync } from 'node:fs';
import { chromium, expect as ui, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

const client = `
  import { useSyncExternalStore } from 'react';
  const params = new URLSearchParams(location.search);
  const id = '30000000-0000-4000-a000-000000000000';
  const version = '40000000-0000-4000-a000-000000000000';
  const other = '50000000-0000-4000-a000-000000000000';
  const today = '2026-12-31';
  const platforms = params.has('single') ? ['instagram'] : ['instagram','tiktok', ...(params.has('x') ? ['x'] : [])];
  const brand = { id, name: '陶艺手记', asOf: today, works: [], platforms: platforms.map(platform => ({
    platform, name: '手作', handle: null, fans: 300, weekNewFans: null, readOn: null,
  })) };
  window.testAccess = {enabled:true};
  window.testSummary = {source:'live', brands:[brand, { ...brand, id:other, name:'木艺手记' }]};
  const businessId = params.get('business') === other ? other : id;
  const startsOn = '2026-12-18';
  const stage = { id:'stage', startsOn, number:1, revision:4, planRevision:1, timeZone:'Asia/Shanghai' };
  const asOf = today + 'T12:00:00Z';
  const goals = platforms.map((platform,index) => ({
    ...(params.has('managed') ? {bindingId:index ? other : id} : {}),
    id: platform, platform, version:2, source:'suggested', positioningVersionId: params.has('missing') ? null : version,
    weeks:index === 0 ? [1000,2000,3000,4000] : [500,1000,1500,2000], confirmedAt:asOf
  }));
  let snapshot = { businessId, today:params.has('ended') ? '2027-01-15' : today, asOf, stage, goals,
    slots:[{id:'s',platforms:['instagram'],revision:1,state:'open',plannedOn:today,title:'上釉试色',direction:'陶艺',workItemId:null}],
    connections:platforms.map(platform => ({platform,id:platform,status:'connected',readThrough:today,lastSuccessAt:asOf})),
    daysFrom:startsOn, days:platforms.map((platform,i) => ({platform,metric:i===2?'impressions':'views',on:'2026-12-22',
      posts:1,unread:0,value:[6000,9000,0][i]})), tries:[],lessons:[],publications:[],waiting:[],undated:[] };
  if (params.has('managed')) snapshot.bindings = Object.fromEntries(goals.map(g=>[g.platform,g.bindingId]));
  if (params.has('added')) snapshot.goals = goals.slice(0,1);
  if (params.has('changed')) snapshot.bindings = {};
  if (params.has('partial')) snapshot.days[1] = {...snapshot.days[1],unread:1,value:1000};
  let businesses = [{businessId,drafts:[{draftId:'draft'}],currentSourceVersionId:params.has('old')?other:version}];
  let level = params.has('free')?'free':'gold';
  const readers = new Set();
  let cache = { snapshot, businesses, level };
  const refresh = () => {
    cache = { snapshot, businesses, level };
    readers.forEach(fn => fn());
  };
  const current = () => useSyncExternalStore(fn => {readers.add(fn); return () => readers.delete(fn)}, () => cache);
  window.scenario = {
    requests:[], mode:params.get('mode'), refresh,
    get data() { return snapshot; },
    date(day) { snapshot = {...snapshot,today:day} },
    member(v) {level=v},
    switchPlatform() {
      snapshot = {...snapshot,bindings:{...snapshot.bindings,instagram:other}};
      if (window.scenario.unreadable) {
        cache = {...cache,snapshot:{...cache.snapshot,bindings:snapshot.bindings}};
        readers.forEach(fn => fn());
      } else refresh();
    },
    replace() {businesses=[{...businesses[0],currentSourceVersionId:other}]},
    updateTikTok() {
      snapshot={...snapshot,stage:{...snapshot.stage,revision:snapshot.stage.revision+1},
        goals:snapshot.goals.map(g=>g.platform==='tiktok'?{...g,version:g.version+1,weeks:[500,1000,1500,3000],source:'revision'}:g)};
      refresh();
    },
    reconfirmElsewhere() {
      businesses=[{...businesses[0],currentSourceVersionId:other}];
      snapshot={...snapshot,stage:{...snapshot.stage,revision:snapshot.stage.revision+1},
        goals:snapshot.goals.map(g=>({...g,version:g.version+1,positioningVersionId:other,source:'revision'}))};
      refresh();
    },
    conflict() {snapshot={...snapshot,stage:{...stage,revision:5},goals:goals.map((g,i)=>i?g:{...g,version:3,weeks:[1000,2000,3000,5000]})}},
  };
  const header = { ...stage, endExclusive:'2027-01-15', today, ended:false };
  const old = { ...header, number:1, today:'2027-01-15', ended:true };
  const second = { ...header, number:2, id:'next', startsOn:'2027-01-15', endExclusive:'2027-02-12', today:'2027-01-15' };
  const past = { ...snapshot, stage:old, today:old.today, goals:goals.map(g=>({...g,current:true})), receipts:[],
    connections:snapshot.connections.map(c=>({...c,readThrough:'2027-01-14',consentRead:true})),
    posts:platforms.map((platform,i)=>({platform,id:platform,postedAt:asOf,observedAt:{views:asOf},
      hasSnapshot:true,metric:i===2?'impressions':'views',reach:[6000,9000,0][i],likes:0,comments:null,shares:0})),
    publications:[{id:'p1',platform:'instagram',publishedAt:asOf,state:'published',plannedStageId:'stage',actualStageId:'next'},
      {id:'p2',platform:'tiktok',simulated:true,plannedStageId:'stage',actualStageId:null}],
    tries:[{id:'try',platform:'instagram',decidedAt:asOf,change:'开场先展示成品',state:'accepted',
      basis:{facts:[{name:'播放',value:5200}],comparedPosts:5,asOf}}] };
  window.scenario.next = () => {
    snapshot={...snapshot,stage:second,today:second.today,goals};
    businesses=[{businessId,drafts:[{draftId:'draft'}],currentSourceVersionId:version}];
    refresh();
  };
  window.scenario.saved = () => {
    const request=window.scenario.requests[0], change=request.goals[0];
    const written={...goals[0],...change,id:'saved',version:3,current:false};
    past.goals=[{...written,id:'after',version:4,weeks:[1000,2000,3000,3000],current:true},written,
      {...goals[0],current:false},past.goals[1]];
    past.receipts=[{stageId:stage.id,requestId:request.requestId,revision:5,goals:[written]}];
    past.stage={...old,revision:6};
  };
  if(params.has('history')) window.scenario.next();
  trpc.growth.stageList={useInfiniteQuery:()=>answer({pages:[{businessId,rows:[second,old]}]})};
  const historyAnswer = (data,kind) => {
    current();
    return {...answer(data),refetch:()=>{
      window.scenario[kind]=(window.scenario[kind]??0)+1;
      if(kind==='detailReads') past.asOf=new Date(Date.parse(past.asOf)+60000).toISOString();
      refresh();
    }};
  };
  trpc.growth.stageDetail={useQuery:({stageId})=>historyAnswer(stageId==='stage'?past:{
    ...past,stage:second,daysFrom:second.startsOn,posts:[],publications:[],slots:[],tries:[],days:[],connections:[]},'detailReads')};
  trpc.growth.stageReceipts={useQuery:({stageId})=>historyAnswer(stageId==='stage'?past:{...past,stage:second,receipts:[]},'receiptReads')};
  trpc.user.getUserProfile.useQuery = () => {
    current();
    return {...answer({id:'u1',nickname:'陶艺'}),isError:!!window.scenario.profileError,
      refetch:()=>{window.scenario.profileError=false;refresh()}};
  };
  trpc.opc.businesses.useQuery = () => answer(current().businesses);
  trpc.opc.read = { useQuery: () => answer({ draftId:'draft', snapshot:{state:'published'},
    report:{available:true,id:businesses[0].currentSourceVersionId,report:{generatedReport:{data:{data:{
      platforms:[{role:'main',platform:'Instagram'}],content:{pillars:['陶艺']},topics:[{title:'上釉试色'}]
    }}}}} }) };
  trpc.user.getEntitlements.useQuery = () => answer({level:current().level});
  trpc.growth.summary.useQuery = () => answer(current().snapshot);
  trpc.useUtils = () => ({
    client:{ growth:{stageReceipts:{query:async ({requestId, position}) => {
      const obsoleteRequestId = (params.has('changed') || window.scenario.retired) &&
        position?.platform==='instagram' && position.bindingId===id && position.positioningVersionId===version ? requestId : undefined;
      if(window.scenario.unreadable || (window.scenario.deliver && requestId===window.scenario.requests[0].requestId)) throw Error('read offline');
      const receipts = window.scenario.savedRequest === requestId ?
        [{requestId,stageId:snapshot.stage.id,revision:snapshot.stage.revision,goals:[snapshot.goals[0]]}] : [];
      return {...snapshot,obsoleteRequestId,goals:snapshot.goals.map(g=>({...g,current:true})),receipts,
        stage:{...snapshot.stage,today:snapshot.today,ended:snapshot.today>=(snapshot.stage.endExclusive??'2027-01-15')}};
    }},summary:{query:async () => {
      if(window.scenario.unreadable) throw Error('read offline');
      return snapshot;
    }}}, opc:{businesses:{query:async () => businesses}},
      user:{getEntitlements:{query:async()=>{
        if (window.scenario.holdMember) await new Promise(resolve => window.scenario.resumeMember = resolve);
        return {level};
      }}} },
    growth:{summary:{setData:refresh,invalidate:refresh}},
    opc:{businesses:{setData:refresh,invalidate:refresh}},user:{getEntitlements:{invalidate:refresh}},
  });
  trpc.growth.acceptGoals = {useMutation:()=>({mutateAsync: async input=>{
    const test=window.scenario;
    test.requests.push(structuredClone(input));
    const mode=test.mode;
    test.mode=null;
    if(mode==='reject') throw Error('GROWTH_VERSION_CONFLICT');
    if(mode==='offline') throw Error('offline');
    if(mode==='slow') await new Promise(resolve=>test.resume=resolve);
    if(input.stage.number!==snapshot.stage.number) throw Error('GROWTH_STAGE_ENDED');
    if(input.stage.expectedRevision!==snapshot.stage.revision) throw Error('GROWTH_VERSION_CONFLICT');
    const past = Math.max(0, Math.floor((Date.parse(snapshot.today)-Date.parse(snapshot.stage.startsOn))/604800000));
    for (const update of input.goals) {
      const prior = snapshot.goals.find(g=>g.platform===update.platform);
      if(update.expectedVersion!==(prior?.version ?? 0)) throw Error('GROWTH_VERSION_CONFLICT');
      if(update.positioningVersionId!==businesses[0].currentSourceVersionId) throw Error('GROWTH_POSITIONING_REQUIRED');
      if(update.weeks.slice(0,past).some((value,i)=>value!==(prior?.weeks[i] ?? 0))) throw Error('GROWTH_PAST_WEEK_CHANGED');
    }
    snapshot={...snapshot,stage:{...snapshot.stage,revision:snapshot.stage.revision+1},goals:snapshot.goals.map(g=>{
      const update=input.goals.find(row=>g.platform===row.platform);
      return update?{...g,...update,version:g.version+1}:g;
    })};
    for (const update of input.goals) {
      if (!snapshot.goals.some(g => g.platform === update.platform)) snapshot.goals.push({...update,version:1,id:update.platform});
    }
    if(params.has('receipt')) test.savedRequest=input.requestId;
    if(mode==='late') await new Promise(resolve=>test.deliver=resolve);
    if(mode==='lostRead') {
      test.unreadable=true;
      throw Error('offline');
    }
    if(mode==='lost') throw Error('offline');
    return {revision:snapshot.stage.revision};
  }})};
`;

let browser: Browser;
let html: string;
const shots = process.env.WORKSPACE_V3_SHOTS;
beforeAll(async () => {
  html = await buildWorkspacePage(client);
  if (shots) writeFileSync(shots + '/f3.html', html);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const click = (page: Page, name: string) => button(page, name).click();
const requests = (page: Page) => page.evaluate('window.scenario.requests') as Promise<unknown[]>;
const scenario = (page: Page, code: string) => page.evaluate('window.scenario.' + code);
const shot = async (page: Page, file: string) => {
  if (shots) {
    await page.waitForTimeout(250);
    await page.screenshot({ path: shots + '/' + file + '.png' });
  }
};
async function workspace(query = '', width = 1440) {
  const tab = await openTab(browser, html, { width });
  tab.page.setDefaultTimeout(3500);
  await tab.page.goto(ORIGIN + '/app/workspace?' + query);
  return tab;
}
async function preview(page: Page) {
  await click(page, '调整 Instagram 目标');
  await page.getByRole('textbox').fill('8000');
  await click(page, '预览调整');
  await ui(button(page, '确认调整')).toBeVisible();
}

it('previews only one platform, preserves past weeks, rejects invalid amounts and cancels without writing', async () => {
  const { page, close, errors } = await workspace();
  try {
    await ui(page.getByLabel('合计 四周播放')).toContainText('15,000 / 15,000');
    await ui(page.getByLabel('合计 四周播放')).toContainText('还差 4,000 次');
    await ui(page.getByText('2 个平台，1 个达标')).toBeVisible();
    await shot(page, 'before-1440');
    await click(page, '调整 Instagram 目标');
    await page.getByRole('textbox').fill('999');
    await ui(button(page, '预览调整')).toBeDisabled();
    await ui(page.getByRole('alert')).toContainText('1,000');
    await page.keyboard.press('Escape');
    await preview(page);
    const dialog = page.getByRole('dialog');
    await ui(dialog).toContainText('不变 · 1,000');
    await ui(dialog).toContainText('4,000 → 3,110');
    await shot(page, 'preview-1440');
    await click(page, '先不改');
    expect(await requests(page)).toEqual([]);
    await preview(page);
    await click(page, '确认调整');
    await ui(page.getByLabel('合计 四周播放')).toContainText('15,000 / 13,000');
    expect(await requests(page)).toEqual([expect.objectContaining({
      stage: { number:1, startsOn:'2026-12-18', timeZone:'Asia/Shanghai', expectedRevision:4 },
      goals: [{ platform:'instagram', expectedVersion:2, positioningVersionId:'40000000-0000-4000-a000-000000000000',
        source:'revision', weeks:[1000,1560,2330,3110] }],
    })]);
    expect(await scenario(page, 'data.goals[1].version')).toBe(2);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

it('exposes only reconfirmation on outdated positioning and no adjustment on missing, expired or ended contexts', async () => {
  const { page, close } = await workspace('old');
  try {
    await click(page, '回定位画布重新确认');
    await ui(button(page, '重新确认目标')).toBeVisible();
    for (const flag of ['old','missing','ended','free']) {
      await page.goto(ORIGIN + '/app/workspace?' + flag);
      await ui(page.getByText('2 个平台，1 个达标')).toBeVisible();
      await ui(button(page, '调整 Instagram 目标')).toHaveCount(0);
      expect(await requests(page)).toEqual([]);
    }
  } finally { await close(); }
}, 20000);

it.each(['replace()', 'conflict()', 'member("free")', 'date("2027-01-01")'])('refuses a stale confirmation after %s', async change => {
  const { page, close } = await workspace();
  try {
    await preview(page);
    await scenario(page, change);
    await click(page, '确认调整');
    await ui(page.getByRole('alert')).toBeVisible();
    expect(await requests(page)).toEqual([]);
    if (change.startsWith('date')) {
      await click(page, '预览调整');
      await ui(page.getByRole('dialog')).toContainText('不变 · 2,000');
      await click(page, '确认调整');
      await ui(page.getByRole('dialog')).toHaveCount(0);
      expect(await scenario(page, 'data.goals[0].weeks')).toEqual([1000,2000,2140,2860]);
    }
  } finally { await close(); }
}, 15000);

it('keeps an unresolved request immutable on dismissal, date change, refresh, navigation and retry', async () => {
  const { page, close } = await workspace('mode=offline', 1280);
  try {
    await preview(page);
    await shot(page, 'preview-1280');
    await click(page, '确认调整');
    await ui(button(page, '再次核对')).toBeVisible();
    await click(page, '稍后核对');
    await scenario(page, 'date("2027-01-01")');
    await scenario(page, 'refresh()');
    await ui(button(page, '调整 TikTok 目标')).toHaveCount(0);
    await click(page, '查看这次调整');
    await ui(page.getByRole('textbox')).toHaveCount(0);
    await shot(page, 'pending-1280');
    const first = await requests(page);
    expect(first).toHaveLength(1);
    await page.goto(ORIGIN + '/app/workspace?business=50000000-0000-4000-a000-000000000000');
    await ui(button(page, '调整 TikTok 目标')).toBeVisible();
    await page.goto(ORIGIN + '/app/workspace?platform=tiktok');
    await click(page, '查看这次调整');
    await ui(page.getByRole('dialog')).toContainText('Instagram');
    await click(page, '再次核对');
    await ui(page.getByRole('dialog')).toHaveCount(0);
    const sent = await requests(page);
    expect(sent).toEqual(first);
    expect(sent[0]).toMatchObject({goals:[{platform:'instagram',weeks:[1000,1560,2330,3110]}]});
    await ui(button(page, '调整 TikTok 目标')).toBeVisible();
  } finally { await close(); }
}, 20000);

it.each(['member("free")','replace()'])('retains the unresolved request when %s prohibits retry', async change => {
  const { page, close } = await workspace('mode=offline');
  try {
    await preview(page);
    await click(page, '确认调整');
    await scenario(page, change);
    await click(page, '再次核对');
    await ui(page.getByRole('alert')).toContainText(/定位|会员/);
    expect(await requests(page)).toHaveLength(1);
    await page.keyboard.press('Escape');
    await ui(button(page, '查看这次调整')).toBeVisible();
    await ui(button(page, '调整 TikTok 目标')).toHaveCount(0);
  } finally { await close(); }
}, 15000);

it('reconciles lost success before any replay and unlocks on a definite rejection', async () => {
  const { page, close } = await workspace('mode=lost');
  try {
    await preview(page);
    await click(page, '确认调整');
    await ui(page.getByLabel('合计 四周播放')).toContainText('15,000 / 13,000');
    expect(await requests(page)).toHaveLength(1);
    expect(await scenario(page, 'data.goals[0].version')).toBe(3);
    await page.goto(ORIGIN + '/app/workspace?mode=reject');
    await preview(page);
    await click(page, '确认调整');
    await ui(page.getByText(/这次调整未保存/)).toBeVisible();
    await ui(button(page, '调整 Instagram 目标')).toBeEnabled();
  } finally { await close(); }
}, 15000);

it('locks through lost response and failed reads, then reconciles from a refreshed summary with no second write', async () => {
  const { page, close } = await workspace('mode=lostRead');
  try {
    await preview(page);
    await click(page, '确认调整');
    await ui(button(page, '再次核对')).toBeEnabled();
    await page.keyboard.press('Escape');
    await click(page, '查看这次调整');
    await scenario(page, 'date("2027-01-01")');
    await click(page, '再次核对');
    await ui(page.getByRole('alert')).toContainText('暂时无法核对');
    await ui(page.getByRole('textbox')).toHaveCount(0);
    await scenario(page, 'unreadable = false');
    await scenario(page, 'refresh()');
    await ui(page.getByRole('dialog')).toHaveCount(0);
    await ui(button(page, '调整 TikTok 目标')).toBeVisible();
    expect(await requests(page)).toHaveLength(1);
    expect(await scenario(page,'data.goals[0].version')).toBe(3);
  } finally { await close(); }
}, 15000);

it('invalidates the editor if the brand changes positioning before preview', async () => {
  const { page, close } = await workspace();
  try {
    await click(page, '调整 Instagram 目标');
    await page.getByRole('textbox').fill('8000');
    await scenario(page,'replace()');
    await click(page, '预览调整');
    await ui(page.getByRole('alert')).toContainText('定位已变化');
    await ui(button(page, '预览调整')).toBeDisabled();
    await click(page, '先不改');
    await ui(button(page, '调整 Instagram 目标')).toHaveCount(0);
    expect(await requests(page)).toEqual([]);
  } finally { await close(); }
}, 15000);

it('distinguishes X impressions, real zero and incomplete views, and cannot dismiss during a slow write', async () => {
  const { page, close } = await workspace('x&partial&mode=slow');
  try {
    await ui(page.getByLabel('合计 四周播放')).toContainText('数据还没读全');
    await ui(page.getByLabel('X 四周展示')).toContainText('0 / 5,000 次展示');
    await click(page, '调整 X 目标');
    await page.getByRole('textbox').fill('4,502');
    await click(page, '预览调整');
    await ui(page.getByRole('dialog')).toContainText('5,000 → 4,500 次展示');
    await click(page, '确认调整');
    await page.waitForFunction('!!window.scenario.resume');
    await page.keyboard.press('Escape');
    await ui(page.getByRole('dialog')).toBeVisible();
    await scenario(page, 'resume()');
    await ui(page.getByRole('dialog')).toHaveCount(0);
    await ui(page.getByLabel('X 四周展示')).toContainText('0 / 4,500 次展示');
    expect(await requests(page)).toHaveLength(1);
  } finally { await close(); }
}, 15000);

it('ignores an earlier receipt after summary confirmation and a second unresolved submission', async () => {
  const { page, close } = await workspace('mode=late');
  try {
    await preview(page);
    await click(page, '确认调整');
    await page.waitForFunction('!!window.scenario.deliver');
    await scenario(page, 'refresh()');
    await click(page, '调整 TikTok 目标');
    await page.getByRole('textbox').fill('4000');
    await click(page, '预览调整');
    await scenario(page, 'mode = "offline"');
    await click(page, '确认调整');
    await ui(button(page, '再次核对')).toBeEnabled();
    await scenario(page, 'deliver()');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await ui(page.getByRole('dialog')).toContainText('核对 TikTok 目标', { timeout: 1500 });
    await click(page, '再次核对');
    await ui(page.getByRole('dialog')).toHaveCount(0);
    const sent = await requests(page);
    expect(sent).toHaveLength(3);
    expect(sent[2]).toEqual(sent[1]);
  } finally { await close(); }
}, 15000);

it('checks the only independent platform after offline delivery failed, another tab switched brand and the page reloaded', async () => {
  const { page, close } = await workspace('managed&single&mode=offline');
  try {
    await preview(page);
    await click(page, '确认调整');
    await ui(button(page, '再次核对')).toBeEnabled();
    expect(await requests(page)).toHaveLength(1);
    await page.goto(ORIGIN + '/app/workspace?managed&single&changed&old');
    await ui(page.getByText(/定位已变化，之前那次调整未保存/)).toBeVisible();
    await ui(button(page, '回定位画布重新确认')).toBeVisible();
    expect(await requests(page)).toEqual([]);
    await page.reload();
    await ui(button(page, '回定位画布重新确认')).toBeVisible();
    await ui(button(page, '查看这次调整')).toHaveCount(0);
  } finally { await close(); }
}, 20000);

it('keeps both platforms locked until a read-only check proves the Instagram binding was replaced', async () => {
  const { page, close } = await workspace('managed&mode=offline');
  try {
    await preview(page);
    await click(page, '确认调整');
    await ui(button(page, '再次核对')).toBeEnabled();
    await scenario(page,'switchPlatform()');
    await click(page, '只查回执');
    await ui(page.getByRole('alert')).toContainText('暂时无法核对');
    await ui(button(page, '调整 TikTok 目标')).toHaveCount(0);
    await scenario(page,'retired=true');
    await click(page, '只查回执');
    await ui(page.getByText(/定位已变化，之前那次调整未保存/)).toBeVisible();
    await ui(button(page, '调整 TikTok 目标')).toBeEnabled();
    await ui(button(page, '调整 Instagram 目标')).toHaveCount(0);
    expect(await requests(page)).toHaveLength(1);
  } finally { await close(); }
}, 20000);

it('recovers a lost success by original receipt even after its independent binding changed', async () => {
  const { page, close } = await workspace('managed&single&mode=lostRead&receipt');
  try {
    await preview(page);
    await click(page, '确认调整');
    await ui(button(page, '再次核对')).toBeEnabled();
    await scenario(page, 'switchPlatform()');
    await click(page, '只查回执');
    await ui(page.getByRole('alert')).toContainText('暂时无法核对');
    await scenario(page, 'unreadable=false');
    await click(page, '只查回执');
    await ui(page.getByText('Instagram 目标已保存（第 3 版）。',{exact:true})).toBeVisible();
    expect(await requests(page)).toHaveLength(1);
  } finally { await close(); }
}, 20000);

it('keeps the uncertain goal locked until explicit positioning reconfirmation, then restores both platforms', async () => {
  const { page, close } = await workspace('mode=offline');
  try {
    await preview(page);
    await click(page, '确认调整');
    await ui(button(page, '再次核对')).toBeEnabled();
    await scenario(page, 'replace()');
    await scenario(page, 'refresh()');
    await ui(button(page, '再次核对')).toHaveCount(0);
    await ui(button(page, '只查回执')).toBeEnabled();
    await click(page, '稍后核对');
    await ui(button(page, '调整 TikTok 目标')).toHaveCount(0);
    await click(page, '查看这次调整');
    await shot(page, 'changed-position');
    await click(page, '回定位画布重新确认');
    await ui(button(page, '重新确认目标')).toBeVisible();
    await click(page, '返回当前阶段');
    await ui(button(page, '查看这次调整')).toBeVisible();
    await ui(button(page, '调整 Instagram 目标')).toHaveCount(0);
    expect(await requests(page)).toHaveLength(1);
    await click(page, '查看这次调整');
    await click(page, '回定位画布重新确认');
    await click(page, '重新确认目标');
    await ui(button(page, '重新确认目标')).toHaveCount(0);
    await click(page, '返回当前阶段');
    await ui(page.getByText(/之前那次调整不再继续/)).toBeVisible();
    await ui(button(page, '调整 Instagram 目标')).toBeEnabled();
    await ui(button(page, '调整 TikTok 目标')).toBeEnabled();
    await shot(page, 'reconfirmed');
    const sent = await requests(page);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({goals:[
      {platform:'instagram', weeks:[1000,2000,3000,4000],expectedVersion:2},
      {platform:'tiktok', weeks:[500,1000,1500,2000],expectedVersion:2},
    ]});
    expect(await page.evaluate(() => Object.keys(sessionStorage).filter(k => k.startsWith('growth:adjust-goal:')))).toEqual([]);
  } finally { await close(); }
}, 20000);

it('ends a pending retry if a newer stage revision arrives only during the preflight read', async () => {
  const { page, close } = await workspace('mode=offline');
  try {
    await preview(page);
    await click(page, '确认调整');
    await ui(button(page, '再次核对')).toBeEnabled();
    await scenario(page, 'conflict()');
    await click(page, '再次核对');
    await ui(page.getByText(/之前那次调整不再继续/)).toBeVisible();
    await ui(button(page, '调整 Instagram 目标')).toBeEnabled();
    expect(await requests(page)).toHaveLength(1);
  } finally { await close(); }
}, 15000);

it('keeps a saved adjustment after a lost reply and a later positioning reconfirmation elsewhere', async () => {
  const { page, close } = await workspace('mode=lostRead');
  try {
    await preview(page);
    await click(page, '确认调整');
    await ui(button(page, '再次核对')).toBeEnabled();
    await scenario(page, 'reconfirmElsewhere()');
    await ui(page.getByText(/之前那次调整不再继续/)).toBeVisible();
    await ui(button(page, '调整 Instagram 目标')).toBeEnabled();
    expect(await scenario(page, 'data.goals[0].weeks')).toEqual([1000,1560,2330,3110]);
    expect(await requests(page)).toHaveLength(1);
  } finally { await close(); }
}, 15000);

it('replays the identical unresolved request across weeks without changing a closed week', async () => {
  const { page, close } = await workspace('mode=offline');
  try {
    await preview(page);
    await click(page, '确认调整');
    await ui(button(page, '再次核对')).toBeEnabled();
    await scenario(page, 'date("2027-01-01")');
    await scenario(page, 'refresh()');
    await click(page, '再次核对');
    await ui(page.getByText(/这次调整未保存/)).toBeVisible();
    const sent = await requests(page);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(await scenario(page,'data.goals[0].weeks')).toEqual([1000,2000,3000,4000]);
    await ui(button(page,'调整 Instagram 目标')).toBeEnabled();
  } finally { await close(); }
}, 15000);

it.each(['offline','slow','late'])('separates a closed stage from a new pending adjustment (%s)', async mode => {
  const { page, close } = await workspace('mode=' + mode);
  try {
    await preview(page);
    await click(page, '确认调整');
    await page.waitForFunction('window.scenario.requests.length===1');
    if (mode === 'late') await scenario(page, 'saved()');
    await scenario(page, 'replace()');
    await scenario(page, 'date("2027-01-15")');
    await scenario(page, 'refresh()');
    await ui(page.getByRole('dialog')).toHaveCount(0);
    await ui(button(page, '查看这次调整')).toHaveCount(0);
    await ui(button(page, '回定位画布重新确认')).toHaveCount(0);
    await scenario(page, 'next()');
    await click(page, '调整 TikTok 目标');
    await page.getByRole('textbox').fill('4000');
    await click(page, '预览调整');
    await scenario(page, 'mode="offline"');
    await click(page, '确认调整');
    await ui(button(page, '再次核对')).toBeEnabled();
    if (mode === 'slow') await scenario(page,'resume()');
    if (mode === 'late') await scenario(page,'deliver()');
    await ui(page.getByRole('dialog')).toContainText('核对 TikTok 目标');
    await click(page, '稍后核对');
    await click(page, '阶段回看');
    await page.getByRole('button',{name:/第 1 阶段/}).click();
    await ui(page.getByRole('status').filter({hasText:'Instagram'}))
      .toContainText(mode === 'late' ? '已保存 · 第 3 版' : '已结束，原结果待查');
    if (mode === 'late') {
      await page.evaluate(() => sessionStorage.clear());
      await page.getByRole('button',{name:/第 2 阶段/}).click();
      await page.getByRole('button',{name:/第 1 阶段/}).click();
      await page.getByText(/目标调整记录/).click();
      await ui(page.getByText(/Instagram 第 3 版/)).toContainText('已保存');
      await ui(page.getByText(/Instagram 第 4 版/)).toContainText('9,000');
    }
    await ui(button(page,'再次核对')).toHaveCount(0);
    await click(page, '返回目标页');
    await click(page, '查看这次调整');
    await ui(page.getByRole('dialog')).toContainText('核对 TikTok 目标');
    expect(await requests(page)).toHaveLength(2);
  } finally { await close(); }
}, 20000);

it('shows capped progress and historical evidence separately from latest observations, including after expiry', async () => {
  const { page, close } = await workspace('history&free&x');
  try {
    await click(page, '阶段回看');
    await page.getByRole('button',{name:/第 1 阶段/}).click();
    const area = page.getByLabel('阶段回看',{exact:true});
    await ui(area).toContainText('15,000 / 15,000 次播放 · 进度 73.3% · 还差 4,000');
    await ui(area).toContainText('0 / 5,000 次展示');
    await ui(area).toContainText('达标 1 / 3');
    await ui(area.getByRole('progressbar',{name:'播放进度'})).toHaveAttribute('aria-valuenow','73.3');
    const zero = area.getByRole('progressbar',{name:'展示进度'});
    await ui(zero).toHaveCSS('height','8px');
    await ui(zero).toHaveCSS('background-color','rgb(239, 237, 231)');
    await ui(zero.locator('i')).toHaveCSS('width','0px');
    await click(page,'刷新记录');
    expect(await scenario(page,'detailReads')).toBe(1);
    expect(await scenario(page,'receiptReads')).toBe(1);
    await area.getByText(/逐帖数据/).click();
    await ui(area).toContainText('赞 0 · 评论 未知');
    await area.getByText(/发布记录/).click();
    await ui(area).toContainText('实际 · 第 2 阶段');
    await ui(area).toContainText('模拟，不计实绩');
    await area.getByText(/试验与当时/).click();
    await ui(area).toContainText('播放 5,200');
    await shot(page,'history');
    await ui(button(page,'调整 Instagram 目标')).toHaveCount(0);
  } finally { await close(); }
}, 20000);

it('preserves the verified owner’s editor through a failed profile refresh', async () => {
  const {page,close} = await workspace();
  try {
    await click(page,'调整 Instagram 目标');
    await page.getByRole('textbox').fill('8120');
    await scenario(page,'profileError=true');
    await scenario(page,'refresh()');
    await ui(page.getByRole('textbox')).toHaveValue('8120');
    await click(page,'先不改');
    await ui(page.getByRole('alert')).toHaveCSS('margin-bottom','12px');
    await click(page,'重新读取资料');
    await ui(button(page,'阶段回看')).toBeVisible();
  } finally { await close(); }
},15000);

it('clears a definite rejection after positioning changes during the write', async () => {
  const {page,close} = await workspace('mode=slow');
  try {
    await preview(page);
    await click(page,'确认调整');
    await page.waitForFunction('!!window.scenario.resume');
    await scenario(page,'replace()');
    await scenario(page,'refresh()');
    await ui(page.getByRole('button',{name:'回定位画布重新确认'}).last()).toBeVisible();
    await scenario(page,'resume()');
    await ui(page.getByRole('dialog')).toHaveCount(0);
    await ui(button(page,'查看这次调整')).toHaveCount(0);
    expect(await requests(page)).toHaveLength(1);
  } finally { await close(); }
},15000);

it('names the platform and written version when a delayed confirmation has a receipt', async () => {
  const {page,close} = await workspace('mode=lost&receipt');
  try {
    await preview(page);
    await click(page,'确认调整');
    await ui(page.getByText('Instagram 目标已保存（第 3 版）。',{exact:true})).toBeVisible();
    expect(await requests(page)).toHaveLength(1);
  } finally { await close(); }
},15000);

it('does not report an Instagram update when only TikTok changed elsewhere', async () => {
  const { page, close } = await workspace('mode=offline');
  try {
    await preview(page);
    await click(page, '确认调整');
    await ui(button(page, '再次核对')).toBeEnabled();
    await scenario(page, 'updateTikTok()');
    await ui(page.getByText(/之前那次调整不再继续/)).toHaveText('本阶段目标已更新，之前那次调整不再继续，请以当前目标为准。');
    await ui(button(page, '调整 Instagram 目标')).toBeEnabled();
    expect(await scenario(page, 'data.goals[0]')).toMatchObject({platform:'instagram',version:2,weeks:[1000,2000,3000,4000]});
    expect(await scenario(page, 'data.goals[1]')).toMatchObject({platform:'tiktok',version:3,weeks:[500,1000,1500,3000]});
    expect(await requests(page)).toHaveLength(1);
  } finally { await close(); }
}, 15000);

it('does not write when membership expires during the final check after changing platform', async () => {
  const { page, close } = await workspace();
  try {
    await page.getByRole('group', { name: '看哪个平台' }).getByText('Instagram').click();
    await preview(page);
    await page.evaluate('window.scenario.holdMember = true');
    await click(page, '确认调整');
    await page.waitForFunction('!!window.scenario.resumeMember');
    expect(await requests(page)).toEqual([]);
    await page.evaluate("window.scenario.member('free'); window.scenario.resumeMember()");
    await ui(page.getByRole('alert')).toContainText('会员');
    expect(await requests(page)).toEqual([]);
  } finally { await close(); }
}, 12000);

it('R4 adds only the missing bound goal, starting this week, after confirmation', async () => {
  const {page,close,errors} = await workspace('managed&added&platform=tiktok');
  try {
    await click(page,'设置 TikTok 目标');
    await page.getByRole('textbox').fill('600');
    await click(page,'预览调整');
    await ui(page.getByRole('dialog')).toContainText('第 2 周 · 本周');
    expect(await requests(page)).toEqual([]);
    await click(page,'确认调整');
    await ui(button(page,'调整 TikTok 目标')).toBeVisible();
    expect(await requests(page)).toMatchObject([{stage:{expectedRevision:4},goals:[
      {platform:'tiktok',expectedVersion:0,bindingId:'50000000-0000-4000-a000-000000000000',weeks:[0,200,200,200]}
    ]}]);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('R4 recovers a first goal with version zero after an uncertain response', async () => {
  const { page, close, errors } = await workspace('managed&added&mode=offline');
  try {
    await click(page, '设置 TikTok 目标');
    await page.getByRole('textbox').fill('600');
    await click(page, '预览调整');
    await click(page, '确认调整');
    await ui(button(page, '再次核对')).toBeVisible();
    const first = await requests(page);
    expect(first).toHaveLength(1);
    await page.goto(ORIGIN + '/app/workspace?managed&added&platform=tiktok');
    await click(page, '查看这次调整');
    await click(page, '再次核对');
    await ui(button(page, '调整 TikTok 目标')).toBeVisible();
    expect(await requests(page)).toEqual(first);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);
