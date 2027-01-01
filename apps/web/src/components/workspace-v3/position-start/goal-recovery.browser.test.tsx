/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

// Keep the real tRPC hooks, QueryClient, visibility/reconnect observers, account keys and history.
// Only the transport is in memory. A held read snapshots its value at dispatch, not delivery.
const entry = `
  import { createElement as h } from 'react';
  import { createRoot } from 'react-dom/client';
  import { QueryClient, QueryClientProvider, focusManager, onlineManager } from '@tanstack/react-query';
  import { observable } from '@trpc/server/observable';
  import { trpc } from '@/trpc/client';
  import AppLayout from '@/app/(zh-hans)/app/layout';
  import { WorkspaceGate } from '@/components/workspace-v3/workspace-gate';
  import { workspaceHistory } from '@/components/workspace-v3/workspace-history';
  const queryClient = new QueryClient({defaultOptions:{queries:{staleTime:30000,retry:false,refetchOnWindowFocus:false}}});
  const now = Date.now;
  window.wake = mode => {
    if (mode !== 'immediate') Date.now = () => now()+35000;
    const manager = mode !== 'reconnect' ? focusManager : onlineManager;
    const set = on => mode !== 'reconnect' ? manager.setFocused(on) : manager.setOnline(on);
    set(false); set(true);
  };
  const old = location.search.includes('business=A');
  const ids = {draftId:'draftB',projectId:'project',roundId:'round',sessionId:'session',moduleId:'module'};
  const other = id => ({...ids,draftId:'draft'+id,sessionId:'session'+id,roundId:'round'+id,projectId:'project'+id});
  const info = {}, states = {};
  const steps = [[['goal','目标'],['topic','赛道与内容'],['audience','人群']],
    [['platform','平台'],['reference','对标']],[['limits','投入与限制'],['resources','已有条件']]].map((row,i)=>{
    const id='step-'+i;
    const value = key => key==='platform'?'YouTube':'手作B';
    info[id]={schema:row.map(([id,title])=>({id,title,required:true})),
      values:Object.fromEntries(row.map(([k])=>[k,{value:value(k),status:'confirmed',nature:'fact'}]))};
    states[id]={version:1,reviewVersion:0,valid:true,body:row.map(([k,t])=>t+'\\n'+value(k)).join('\\n\\n')};
    return {id,title:'资料'+i};
  });
  const today='2026-12-27', workflow={id:'sim-blank-seven',kind:'document',reportGeneration:false,steps};
  let created=false, published=false, actor='user';
  const brand = id => ({id,name:'品牌'+id,platforms:[],works:[],asOf:today});
  window.writes=0;
  window.requestIds=[];
  window.others=[];
  const emptyDraft = id => ({...other(id),information:Object.fromEntries(steps.map(({id})=>[id,{...info[id],values:{}}])),
    snapshot:{workflow,steps:Object.fromEntries(steps.map(({id})=>[id,{...states[id],valid:false,body:''}])),state:'draft'}});
  const respond = ({path,input}) => {
    switch(path){
      case 'user.getUserProfile':return {id:actor,nickname:'会员'};
      case 'user.getEntitlements':return {level:'gold'};
      case 'credits.getBalance':return {credits:0};
      case 'workspaceV3.access':return {enabled:true};
      case 'firstLoop.access':return {actor,localSimulation:true,simulationRegistration:'sim-blank-seven'};
      case 'workspaceV3.summary':return {source:'live',brands:[...(old?[brand('A'),brand('C')]:[]),...(published?[brand('B')]:[])]};
      case 'opc.businesses':
        return [...(old?[{businessId:'A',name:'品牌A',drafts:[],currentSourceVersionId:'revoked'}]:[]),
          ...(created?[{businessId:'B',name:'品牌B',drafts:[window.wrongList?other('B'):ids],currentSourceVersionId:published?'vB':null}]:[]),
          ...window.others.map(id=>({businessId:id,name:'品牌'+id,drafts:[other(id)],currentSourceVersionId:null}))];
      case 'opc.start':
        if(created){window.others=['D'];return {draftId:'draftD',businessId:'D'}}
        created=true;return {draftId:ids.draftId,businessId:'B'};
      case 'opc.read':
        if(input.draftId!==ids.draftId)return emptyDraft(input.draftId.slice(-1));
        return {...ids,information:info,snapshot:{workflow,steps:states,state:published?'published':'draft'},
        ...(published?{sessionId:window.wrongSession?'other':'session',roundId:window.wrongRound?'other':'round',report:{id:'vB',available:true}}:{})};
      case 'opc.library':return {businesses:[]};
      case 'opc.catalog':return [];
      case 'growth.summary':return {businessId:input.businessId,today,asOf:today+'T12:00:00Z',stage:null,days:[],goals:[],slots:[],
        lessons:[],tries:[],publications:[],connections:[],undated:[],waiting:[]};
      case 'workbench.execute':window.writes++;window.requestIds.push(input.requestId);published=!window.uncommitted;return {accepted:true};
      default:throw Error(path);
    }
  };
  const directory = ['workspaceV3.summary','opc.businesses'];
  const key = path => [path.split('.')];
  const waiting = [];
  window.holdOld = () => {
    window.hold=true;
    for (const path of directory) void queryClient.refetchQueries({queryKey:key(path)});
    window.hold=false;
    return waiting.length;
  };
  window.release = () => waiting.splice(0).forEach(send=>send());
  window.cached = () => directory.map(path=>queryClient.getQueryData([...key(path),{type:'query'}]));
  window.refreshList = () => queryClient.refetchQueries({queryKey:key('opc.businesses')});
  window.leave = () => workspaceHistory.open('/app/workspace?business=C&tab=goals&platform=all',{businessId:'A',tab:'goals',platform:'all'});
  window.switchUser = (next='other') => {actor=next;return queryClient.refetchQueries({queryKey:key('user.getUserProfile')})};
  const link = () => ({op}) => observable(observer=>{
    const data=respond(op);
    const send=()=>{observer.next({result:{data}});observer.complete()};
    if(window.hold && directory.includes(op.path)) waiting.push(send);
    else if(window.pauseWrite && op.path==='workbench.execute'){
      window.delayed=send;window.drop=()=>observer.error(Error('lost receipt'));
    }
    else if(window.pauseCreate && op.path==='opc.start') window.created=send;
    else if(published && op.path==='workspaceV3.summary' && window.fail){window.fail=false;observer.error(Error('offline'))}
    else if(published && op.path==='workspaceV3.summary' && window.pause){window.delayed=send}
    else send();
  });
  const client=trpc.createClient({links:[link]});
  createRoot(document.getElementById('root')).render(h(trpc.Provider,{client,queryClient},
    h(QueryClientProvider,{client:queryClient},h(AppLayout,null,h(WorkspaceGate)))));
`;

let html: string;
let browser: Browser;
beforeAll(async () => {
  html = await buildWorkspacePage('',entry);
  browser = await chromium.launch();
},60000);
afterAll(async () => { await browser?.close(); });

const button = (page: Page, name: string) => page.getByRole('button',{name,exact:true});
const settle = (page: Page) => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
async function prepare(page: Page, old: boolean) {
  await page.goto(ORIGIN+'/app/workspace'+(old?'?business=A&tab=goals':''));
  for (const label of [old?'重新做一份定位':'建立定位草稿','预览定位','查看定位与执行方案','查看完整报告','确认定稿']) {
    await button(page,label).click({timeout:3500});
  }
}
async function checkGoal(page: Page) {
  await ui(page).toHaveURL(ORIGIN+'/app/workspace?business=B&tab=goals&platform=all');
  await ui(button(page,'确认目标，预览计划')).toBeVisible();
  await ui(page.getByText('手作B · YouTube')).toBeVisible();
  expect(await page.evaluate('window.writes')).toBe(1);
}

for (const old of [true,false]) {
  const label=old?'replacing A':'first brand';
  it.each(['reconnect','focus'])('retains a read-only retry when the list refresh wins after 35s on %s, '+label, async mode => {
    const {page,close,errors}=await openTab(browser,html,{width:old?1440:1280});
    try {
      await prepare(page,old);
      await page.evaluate('window.fail=true');
      await button(page,'确定定稿').click();
      await ui(page.getByRole('alert')).toContainText('已定稿');
      await page.evaluate("window.wake('"+mode+"')");
      await page.waitForFunction("window.cached()[1].some(b=>b.currentSourceVersionId==='vB')");
      await settle(page);
      await ui(button(page,'重试')).toBeVisible();
      await ui(button(page,old?'重新做一份定位':'建立定位草稿')).toHaveCount(0);
      await button(page,'重试').click();
      await checkGoal(page);
      expect(errors).toEqual([]);
    } finally { await close(); }
  },15000);

  it('discards pre-publish summary and list responses delivered after entering B, '+label, async () => {
    const {page,close,errors}=await openTab(browser,html,{width:old?1440:1280});
    try {
      await prepare(page,old);
      expect(await page.evaluate('window.holdOld()')).toBe(2);
      await button(page,'确定定稿').click();
      await checkGoal(page);
      await page.evaluate('window.release()');
      await settle(page);
      expect(await page.evaluate('window.cached()')).toMatchObject([
        {brands:expect.arrayContaining([expect.objectContaining({id:'B'})])},
        expect.arrayContaining([expect.objectContaining({businessId:'B',currentSourceVersionId:'vB'})]),
      ]);
      await checkGoal(page);
      expect(errors).toEqual([]);
    } finally { await close(); }
  },15000);
}

it('keeps B during immediate focus refresh and rejects a different round without publishing again', async () => {
  const {page,close,errors}=await openTab(browser,html);
  try {
    await prepare(page,true);
    await page.evaluate('window.wrongRound=true');
    await button(page,'确定定稿').click();
    await ui(page.getByRole('alert')).toContainText('已定稿');
    expect(new URL(page.url()).searchParams.get('business')).toBe('A');
    await page.evaluate('window.wrongRound=false;window.pause=true');
    await button(page,'重试').click();
    await page.waitForFunction('!!window.delayed');
    await page.evaluate("window.wake('immediate')");
    await page.waitForFunction("window.cached()[1].some(b=>b.currentSourceVersionId==='vB')");
    await settle(page);
    await ui(page.getByText('正在打开首月目标…')).toBeVisible();
    await page.evaluate('window.delayed()');
    await checkGoal(page);
    expect(errors).toEqual([]);
  } finally { await close(); }
},15000);

it.each(['leave','switchUser','leaveAndBack'])('ignores the delayed success after %s', async action => {
  const {page,close,errors}=await openTab(browser,html);
  try {
    await prepare(page,true);
    await page.evaluate(action==='leaveAndBack'?'window.pauseWrite=true':'window.pause=true');
    await button(page,'确定定稿').click();
    await page.waitForFunction('!!window.delayed');
    await page.evaluate(action==='switchUser'?'window.switchUser()':'window.leave()');
    if (action==='leaveAndBack') {
      await ui(page).toHaveURL(/business=C/);
      await page.goBack();
      await ui(page).toHaveURL(/business=A/);
    }
    await settle(page);
    await page.evaluate('window.delayed()');
    await settle(page);
    expect(new URL(page.url()).searchParams.get('business')).toBe(action==='leave'?'C':'A');
    expect(await button(page,'确认目标，预览计划').count()).toBe(0);
    expect(await page.evaluate('window.cached()[0].brands.map(b=>b.id)')).toEqual(['A','C']);
    expect(await page.evaluate('window.writes')).toBe(1);
    expect(errors).toEqual([]);
  } finally { await close(); }
},15000);

async function delayReceipt(page: Page, old: boolean) {
  await prepare(page,old);
  await page.evaluate('window.pauseWrite=true');
  await button(page,'确定定稿').click();
  await page.waitForFunction('!!window.delayed');
}

for (const old of [true,false]) {
  const label=old?'replacing A':'first brand';
  const create=old?'重新做一份定位':'建立定位草稿';
  it.each(['editing','creating','lost'])('leaves D alone on the same URL while %s, '+label, async mode => {
    const {page,close,errors}=await openTab(browser,html,{width:old?1440:1280});
    try {
      await delayReceipt(page,old);
      const origin=page.url();
      await page.evaluate('window.refreshList()');
      if (mode==='creating') await page.evaluate('window.pauseCreate=true');
      await button(page,create).click({timeout:3500});
      const answer=page.getByRole('textbox',{name:'回答教练'});
      if (mode==='creating') await page.waitForFunction('!!window.created');
      else await answer.fill('D 的新目标',{timeout:3500});
      await page.evaluate(mode==='lost'?'window.drop()':'window.delayed()');
      await settle(page);
      expect(page.url()).toBe(origin);
      if (mode==='creating') {
        await page.evaluate('window.created()');
        await answer.fill('D 的新目标',{timeout:3500});
      }
      await ui(answer).toHaveValue('D 的新目标');
      expect(await page.evaluate('window.writes')).toBe(1);
      expect(errors).toEqual([]);
    } finally { await close(); }
  },15000);

  it.each(['list first','failure first'])('recovers a lost receipt with %s, '+label, async order => {
    const {page,close,errors}=await openTab(browser,html,{width:old?1440:1280});
    try {
      await delayReceipt(page,old);
      await page.evaluate('window.fail=true');
      if (order==='failure first') {
        await page.evaluate('window.drop()');
        await ui(page.getByRole('dialog')).toContainText('暂时没确认到结果');
      }
      await page.evaluate('window.refreshList()');
      await settle(page);
      if (order==='list first') await page.evaluate('window.drop()');
      await ui(button(page,'重试')).toBeVisible({timeout:2000});
      await button(page,'重试').click();
      await checkGoal(page);
      expect(errors).toEqual([]);
    } finally { await close(); }
  },15000);
}

it.each(['selected','auto-displayed'])('keeps input in the %s draft D after a delayed receipt', async mode => {
  const {page,close,errors}=await openTab(browser,html);
  try {
    await delayReceipt(page,false);
    await page.evaluate(mode==='selected'?"window.others=['E','D'];window.refreshList()":"window.others=['D'];window.refreshList()");
    const picker=page.getByLabel('选择定位记录');
    if (mode==='selected') await picker.selectOption('draftD',{timeout:3500});
    const answer=page.getByRole('textbox',{name:'回答教练'});
    await answer.fill('我要继续写 D',{timeout:3500});
    await page.evaluate('window.delayed()');
    await settle(page);
    expect(page.url()).toBe(ORIGIN+'/app/workspace');
    await ui(picker).toHaveValue('draftD');
    await ui(answer).toHaveValue('我要继续写 D');
    expect(errors).toEqual([]);
  } finally { await close(); }
},15000);

it('keeps a lost receipt recoverable when a second retry fails before sending', async () => {
  const {page,close,errors}=await openTab(browser,html);
  try {
    await delayReceipt(page,true);
    await page.evaluate('window.drop()');
    await ui(page.getByRole('dialog')).toContainText('暂时没确认到结果');
    await page.evaluate("Object.defineProperty(navigator,'onLine',{value:false,configurable:true})");
    await button(page,'确定定稿').click();
    await settle(page);
    await page.evaluate("Object.defineProperty(navigator,'onLine',{value:true});window.refreshList()");
    await checkGoal(page);
    expect(errors).toEqual([]);
  } finally { await close(); }
},15000);

it.each(['wrongList','wrongSession','wrongRound'])('rejects %s on lost receipt, then retries reads only', async flag => {
  const {page,close,errors}=await openTab(browser,html);
  try {
    await delayReceipt(page,false);
    await page.evaluate('window.'+flag+'=true;window.refreshList()');
    await settle(page);
    await page.evaluate('window.drop()');
    await ui(button(page,'重试')).toBeVisible({timeout:2500});
    expect(page.url()).toBe(ORIGIN+'/app/workspace');
    await page.evaluate('window.'+flag+'=false');
    await button(page,'重试').click();
    await checkGoal(page);
    expect(errors).toEqual([]);
  } finally { await close(); }
},15000);

it('reuses the publish key after a failed write and a list refresh', async () => {
  const {page,close,errors}=await openTab(browser,html);
  try {
    await prepare(page,false);
    await page.evaluate('window.pauseWrite=window.uncommitted=true');
    await button(page,'确定定稿').click();
    await page.waitForFunction('!!window.drop');
    await page.evaluate('window.drop()');
    await ui(page.getByRole('dialog')).toContainText('暂时没确认到结果');
    await page.evaluate('window.pauseWrite=window.uncommitted=false;window.refreshList()');
    await button(page,'确定定稿').click();
    await ui(button(page,'确认目标，预览计划')).toBeVisible();
    const ids=await page.evaluate('window.requestIds') as string[];
    expect(ids).toEqual([expect.any(String),ids[0]]);
    expect(errors).toEqual([]);
  } finally { await close(); }
},15000);

it('accepts the late receipt after an automatic list refresh without a user choice', async () => {
  const {page,close,errors}=await openTab(browser,html);
  try {
    await delayReceipt(page,true);
    await page.evaluate('window.refreshList()');
    await ui(button(page,'重新做一份定位')).toBeVisible();
    await page.evaluate('window.delayed()');
    await checkGoal(page);
    expect(errors).toEqual([]);
  } finally { await close(); }
},15000);

it('retires an unanswered publish when the profile switches away and back', async () => {
  const {page,close,errors}=await openTab(browser,html);
  try {
    await delayReceipt(page,true);
    await page.evaluate('window.refreshList()');
    await ui(button(page,'重新做一份定位')).toBeVisible();
    await page.evaluate('window.switchUser()');
    await settle(page);
    await page.evaluate("window.switchUser('user')");
    await settle(page);
    await page.evaluate('window.delayed()');
    await settle(page);
    expect(new URL(page.url()).searchParams.get('business')).toBe('A');
    expect(await page.evaluate('window.writes')).toBe(1);
    expect(errors).toEqual([]);
  } finally { await close(); }
},15000);

for (const receipt of ['success','lost']) {
  it.each(['platform','text','field','import','single','paste','untouched'])('auto-displayed D with %s and a '+receipt+' B receipt', async edit => {
    const {page,close,errors}=await openTab(browser,html,{width:receipt==='success'?1440:1280});
    try {
      await delayReceipt(page,false);
      const origin=page.url();
      await page.evaluate("window.others=['D'];window.refreshList()");
      const picker=page.getByLabel('选择定位记录');
      await ui(picker).toHaveValue('draftD');
      const field=button(page,'平台');
      await ui(field).toBeVisible();
      const answer=page.getByRole('textbox',{name:'回答教练'});
      if (edit==='platform') {
        await field.click();
        await button(page,'YouTube').click();
        await button(page,'就这些').click();
        await ui(field).toContainText('YouTube');
        await ui(page.getByText('正在填写 · 对标')).toBeVisible();
      } else if (edit==='text') {
        await answer.fill('D 的目标');
      } else if (edit==='field') {
        await page.getByRole('textbox',{name:'目标',exact:true}).fill('D 的目标');
      } else if (edit!=='untouched') {
        await button(page,'我已有定位').click();
        await page.getByLabel('已有定位内容').fill(edit==='import'?'目标：D 的目标':'D 的目标');
        if (edit==='import') await button(page,'填入这一步').click();
        if (edit==='single') await button(page,'填入「目标」').click();
      }
      if (edit!=='untouched' && edit!=='paste') await ui(picker).toBeDisabled();
      await page.evaluate(receipt==='success'?'window.delayed()':'window.drop()');
      await settle(page);
      expect(await page.evaluate('window.writes')).toBe(1);
      if (edit==='untouched') {
        await checkGoal(page);
      } else {
        expect(page.url()).toBe(origin);
        await ui(picker).toHaveValue('draftD');
        if (edit==='platform') {
          await ui(field).toContainText('YouTube');
          await answer.fill('D 的对标账号');
          await ui(page.getByRole('textbox',{name:'对标',exact:true})).toHaveValue('D 的对标账号');
          await ui(field).toContainText('YouTube');
        } else if (edit==='paste') {
          await ui(page.getByLabel('已有定位内容')).toHaveValue('D 的目标');
        } else {
          await ui(page.getByRole('textbox',{name:'目标',exact:true})).toHaveValue('D 的目标');
        }
        expect(page.url()).toBe(origin);
      }
      expect(errors).toEqual([]);
    } finally { await close(); }
  },15000);
}
