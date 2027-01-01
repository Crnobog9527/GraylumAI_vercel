/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

import { checkRepairs } from './coach-repairs.fixture';
const fixture = `
  import { createElement as h, useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import { AccountReads } from '@/components/workspace-v3/account-reads';
  import { ReportHistory } from '@/components/workspace-v3/report-review';
  import { VoiceWorkspace } from '@/components/voice/voice-workspace';
  import { SAMPLE_REPORT_BODY } from '@/components/chat-display/fixtures/report';
  import { SAMPLE_REPORT_DATA } from '@repo/api/src/shared/reportDataSample';
  const q=new URLSearchParams(location.search);
  const rows=[2,1].map(version=>({version,current:version===2,platform:null,roundId:'round'+version,draftId:'A',createdAt:'2026-12-20'}));
  const actor='reader';
  if(q.has('reviewed')) localStorage.setItem('report-review:reader:A:round2','old-review');
  const grant=()=>answer(q.has('free')?null:{actor,localSimulation:true});
  let statusCode=0;
  window.statusCode=code=>{statusCode=code;window.setAccountStatus(code)};
  trpc.firstLoop.access.useQuery=()=>statusCode>0?
    {...grant(),isError:true,error:{data:{httpStatus:statusCode}}}:grant();
  trpc.firstLoop.fusionReview={
    history:{useQuery:()=>answer({actor,rows})},
    report:{useQuery:({draftId,roundId})=>q.has('deny')||statusCode===502?{isError:true,refetch:()=>window.statusCode(0)}:answer({
      actor,draftId,roundId,platform:null,current:roundId==='round2',versionId:roundId,
      ...(q.has('rich')&&roundId==='round2'?{
        quote:{credits:1730,maxRounds:2,requestId:'isolated'},strategy:{data:SAMPLE_REPORT_DATA,textEdited:[],dropped:[]}
      }:{}),
      body:q.has('rich')&&roundId==='round2'?SAMPLE_REPORT_BODY:roundId==='round2'?'## 给谁看\\n为第一次做巴斯克蛋糕的人，讲清楚怎样判断出炉时机。\\n\\n## 内容方向\\n先拍脱模前后的区别，再讲怎么避免开裂。\\n\\n## 变现路径\\n展示成品，提供周末体验课预约。':'## 旧版定位\\n为熟手演示裱花技巧。'
    })},simulate:{useMutation:()=>({})}
  };
  const profile={tone:'像在店里和熟客聊天，平实，偶尔自嘲',sentenceLength:'一句一个动作，重要的话单独成句',openings:'先给结果',
    stance:'有主见，会说清楚原因',phrases:['不太甜','就这一步'],avoid:['家人们'],platforms:'朋友圈更口语，长文会讲来龙去脉',samples:[]};
  const confirmed={businessId:'A',id:'one',profile,version:2,status:'confirmed',sources:[],shared:true,targets:{},mode:'selected'};
  const state={revision:1,enabled:true,confirmed,latest:null,history:[],documents:[],brands:[{id:'A',name:'阿宁的私房烘焙',accounts:{}}]};
  trpc.voice={selection:{useQuery:()=>answer({active:true,state:q.has('empty')?null:state})}};
  trpc.useUtils=()=>({client:{voice:{}}});
  import { Conversations, useThread, CoachPanel, Decision } from '@/components/assistant-preview/panel';
  function ScopeTest() {
    const [scope,swap]=useState({});
    window.swap=swap;
    const chat=useThread({actor,brand:'A',work:'cup',platform:'X',node:'draft',field:'title',source:'v1',selection:q.has('multi')?'multiple':'single',...scope});
    window.chat=chat;
    return h(CoachPanel,{chat,role:'编剧',subject:'标题',intro:'模拟',quick:[],answer:async text=>{
      if(text==='等待') await new Promise(resolve=>window.release=resolve);
      return {reply:'返回'+text,options:[{text:'一'},{text:'二'}]};
    }},h(Decision,{chat}));
  }
  function Sample(){
    if(q.has('scopes')) return h(Conversations,null,h(ScopeTest));
    const [status,set]=useState(0);window.setAccountStatus=set;
    window.revise=()=>{state.revision++;set(-2)};
    const profile={...answer({id:status===-1?'other':actor}),isError:status>0,error:{data:{httpStatus:status}}};
    return q.has('voice')||q.has('empty')? h(VoiceWorkspace,{onOpenDocuments:()=>{}},'文风未开放'):
      h(AccountReads.Provider,{value:{grant:grant(),profile}},h(ReportHistory,{businessId:'A'}));
  }
  queueMicrotask(()=>{
    document.getElementById('root').hidden=true;
    const mount=document.body.appendChild(document.createElement('main'));
    mount.style.cssText='max-width:1260px;margin:auto;padding:18px 28px;height:100vh;overflow:auto;font-size:14px;display:flex;flex-direction:column;gap:12px';
    createRoot(mount).render(h(Sample));
  });
`;
let browser: Browser, html:string;
beforeAll(async()=>{
  html=await buildWorkspacePage(fixture,undefined,false,false,{},true);
  browser=await chromium.launch();
},60000);
afterAll(async()=>{
  const start=Date.now();
  if(!browser) return;
  const remaining=browser.contexts().length;
  await browser.close();
  console.log('Chromium close ms',Date.now()-start,'open contexts before close',remaining);
  expect(remaining).toBe(0);
  expect(browser.isConnected()).toBe(false);
},60000);
checkRepairs((content=html)=>openTab(browser,content));

for(const width of [1440,1280]) it('restricts report questions and previews to the selected source at '+width,async()=>{
  const {page,close,errors}=await openTab(browser,html,{width});
  try {
    await page.goto(ORIGIN);
    await page.getByText('报告与评审',{exact:true}).click();
    const box=page.getByLabel('给教练发消息');
    await ui(page.locator('dialog textarea')).toHaveCount(0);
    await box.fill('只属于第一章');
    await page.evaluate('window.setAccountStatus(500)');
    await page.getByText('变现部分再展开',{exact:true}).click();
    await ui(page.getByRole('log')).toContainText('正在回复');
    await ui(box).toHaveValue('只属于第一章');
    await ui(page.getByLabel('当前章节')).toHaveCount(0);
    await ui(page.getByRole('log')).toContainText('体验课');
    await box.fill('内容方向写得更具体');await box.press('Enter');
    await ui(page.locator('ins')).toContainText('脱模');
    await page.getByText('不用',{exact:true}).click();
    await ui(page.locator('ins')).toHaveCount(0);
    await box.fill('只属于当前报告');
    await page.getByText('第 1 版',{exact:true}).click();
    await ui(box).toHaveValue('');
    await page.getByText('变现部分再展开').click();
    await ui(page.getByRole('log')).toContainText('没有变现依据');
    await ui(page.locator('body')).not.toContainText('体验课');
    await page.evaluate('window.setAccountStatus(403)');
    await ui(box).toHaveCount(0);
    await ui(page.locator('body')).not.toContainText('裱花');
    expect(errors).toEqual([]);
  } finally {await close();}
},30000);

it.each(['free','deny'])('shows no restricted report or coach for %s',async flag=>{
  const {page,close}=await openTab(browser,html);
  try {
    await page.goto(ORIGIN+'/?'+flag);
    if(flag==='deny') {
      await page.getByText('报告与评审',{exact:true}).click();
      await ui(page.getByRole('alert')).toContainText('无法读取');
    }
    await ui(page.locator('textarea')).toHaveCount(0);
    await ui(page.locator('body')).not.toContainText('体验课');
  } finally {await close();}
});

it('keeps typing while waiting and retries a failed question without a write',async()=>{
  const {page,errors,close}=await openTab(browser,html);
  try {
    await page.goto(ORIGIN+'/?voice');
    const box=page.getByLabel('给教练发消息');
    await ui(page.getByLabel('发送',{exact:true})).toBeDisabled();
    await box.fill('更直接一点');await box.press('Enter');
    await box.fill('下一句');
    await ui(page.getByLabel('取消回复')).toHaveCount(0);
    await ui(page.locator('ins').first()).toContainText('直接');
    await ui(box).toHaveValue('下一句');
    await page.getByText('句子再短一点',{exact:true}).click();
    await ui(page.locator('ins')).toHaveCount(3);
    await page.getByText('不改了',{exact:true}).click();
    await ui(page.locator('ins')).toHaveCount(0);
    await page.context().setOffline(true);
    await box.press('Enter');
    await ui(box).toHaveValue('下一句');
    await ui(page.getByRole('log')).toContainText('网络不可用');
    await page.context().setOffline(false);
    await page.getByRole('button',{name:'重试',exact:true}).click();
    await ui(box).toHaveValue('');
    await ui(page.getByRole('log')).toContainText('下一句');
    expect(errors).toEqual([]);
  } finally {await close();}
},20000);

it('previews three answers and allows corrections without a voice account',async()=>{
  const {page,errors,close}=await openTab(browser,html);
  try {
    await page.goto(ORIGIN+'/?empty');
    for(const text of ['像和熟客聊天','短句，一句一件事','赋能、闭环']) await page.getByRole('button',{name:text}).click();
    await ui(page.getByText('文风草稿预览')).toBeVisible();
    await ui(page.getByText(/重答/)).toHaveCount(0);
    const box=page.getByLabel('给教练发消息');
    await box.fill('语气改成爱开玩笑');await box.press('Enter');
    await ui(page.locator('dl')).toContainText('爱开玩笑');
    await ui(page.locator('dl')).toContainText('赋能、闭环');
    expect(errors).toEqual([]);
  } finally {await close();}
},20000);

it('isolates manual edits, retains the unsent question on transient failure and removes it on refusal',async()=>{
  const {page,close,errors}=await openTab(browser,html);
  try {
    await page.goto(ORIGIN+'/?voice');
    const box=page.getByLabel('给教练发消息');
    await box.fill('暂存的文风要求');
    await page.evaluate('window.statusCode(500)');
    await page.getByRole('button',{name:'修改',exact:true}).click();
    await ui(box).toHaveCount(0);
    await page.getByRole('button',{name:'取消',exact:true}).click();
    await ui(box).toHaveValue('暂存的文风要求');
    await page.evaluate('window.statusCode(403)');
    await ui(box).toHaveCount(0);
    await ui(page.locator('body')).not.toContainText('像在店里');
    expect(errors).toEqual([]);
  } finally {await close();}
},20000);

it('removes questions immediately when another account is read',async()=>{
  const {page,close}=await openTab(browser,html);
  try {
    await page.goto(ORIGIN);
    await page.getByText('报告与评审',{exact:true}).click();
    const box=page.getByLabel('给教练发消息');
    await box.fill('第一位用户');
    await page.evaluate('window.setAccountStatus(-1)');
    await ui(box).toHaveCount(0);
    await ui(page.getByText('账号或权限已变化，关闭报告')).toBeVisible();
  } finally {await close();}
});

it('keeps each simulated conversation separate across all scope dimensions',async()=>{
  const {page,close}=await openTab(browser,html);
  try {
    await page.goto(ORIGIN+'/?scopes');
    const box=page.getByLabel('给教练发消息');
    await box.fill('只属于这个节点');
    for (const field of ['actor','brand','work','platform','node','field']) {
      await page.evaluate('window.swap({'+field+':"other"})');
      await ui(box).toHaveValue('');
      await box.fill(field);
    }
    await page.evaluate('window.swap({})');
    await ui(box).toHaveValue('只属于这个节点');
    await box.fill('a'.repeat(1001));
    await box.press('Enter');
    await ui(page.getByRole('log')).toContainText('返回'+'a'.repeat(1001));
    await ui(box).toHaveValue('');
  } finally {await close();}
},20000);

it('allows asking about the original even with an earlier review receipt',async()=>{
  const {page,close}=await openTab(browser,html);
  try {
    await page.goto(ORIGIN+'/?reviewed');
    await page.getByText('报告与评审',{exact:true}).click();
    await ui(page.getByText('查看报告原文')).toBeVisible();
    await page.getByText('变现部分再展开').click();
    await ui(page.getByRole('log')).toContainText('体验课');
    await ui(page.locator('dialog textarea')).toHaveCount(0);
  } finally {await close();}
});
