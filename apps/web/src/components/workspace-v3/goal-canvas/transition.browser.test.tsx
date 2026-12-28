/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { writeFileSync } from 'node:fs';
import { chromium, expect as ui, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

// The real history page, query cache, session storage and form, with synthetic
// transport only. No account or network services required.
const entry = `
  import { createElement as h } from 'react';
  import { createRoot } from 'react-dom/client';
  import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
  import { httpLink } from '@trpc/client';
  import { trpc } from '@/trpc/client';
  import { AccountReads } from '@/components/workspace-v3/account-reads';
  import { GoalCanvas } from '@/components/workspace-v3/goal-canvas';
  import { History } from '@/components/workspace-v3/goal-canvas/history';
  import { addDays, reviseWeeks } from '@repo/api/src/shared/growth';
  import '@/app/globals.css';
  const id=n=>'41000000-0000-4000-8000-'+String(n).padStart(12,'0');
  const actor=id(1),businessId=id(2),today='2026-12-29',asOf=today+'T12:00:00Z';
  const params=new URLSearchParams(location.search);
  const platforms=['instagram','tiktok'];
  const samples={instagram:[4500,3900,600,500,500],tiktok:[600,700,800,1200,1700]};
  const options=Object.fromEntries(platforms.map((key,i)=>[key,{goalId:id(10+i),bindingId:id(20+i),
    actual:i?5000:10000,target:i?9000:6000,complete:true,frequency:12,typical:i?800:600,sample:5,outliers:0,
    baseline:i?10400:6900,suggested:i?10000:7500}]));
  const header=(number,startsOn,endExclusive,ended)=>({id:id(number+2),number,startsOn,endExclusive,ended,today,revision:1,planRevision:0,timeZone:'UTC'});
  const old=header(1,'2026-12-01',today,true);
  const previous=()=>JSON.parse(localStorage.result || 'null');
  const make=p=>({...header(2,p.startsOn,addDays(p.startsOn,28),false),planRevision:p.plan?1:0});
  const read=(path,input)=>{
    const saved=previous();
    if(path==='businesses')return [{businessId,currentSourceVersionId:id(6),drafts:[{draftId:id(7)}]}];
    if(path==='summary'){
      const d=read('transitionDetail',{stageId:previous()?id(4):id(3)});
      return {...d,positionAvailable:true,lessons:[],bindings:{instagram:id(20),tiktok:id(21)}};
    }
    if(path==='stageList')return {rows:saved?[make(saved),old]:[old],businessId,asOf,nextCursor:null};
    const first=input.stageId===old.id;
    const stage=first?old:make(saved);
    const active=platforms.filter(k=>first||saved.choices[k].mode!=='omit');
    const goals=active.map((platform,i)=>{
      const row=options[platform],pick=saved?.choices[platform];
      const total=first?row.target:pick.mode==='custom'?pick.total:pick.mode==='suggested'?row.suggested:row.baseline;
      return {id:id(30+i),current:true,version:1,platform,positioningVersionId:id(6),bindingId:id(20+i),confirmedAt:asOf,weeks:reviseWeeks([0,0,0,0],total,1)};
    });
    const base={businessId,stage,asOf,goals};
    if(path==='stageReceipts')return {...base,receipts:[]};
    const rows=saved&&Object.fromEntries(platforms.map(k=>[k,{...options[k],...saved.choices[k]}]));
    return {...base,today,daysFrom:stage.startsOn,waiting:[],undated:[],tries:[],publications:[],
      slots:first?[]:(saved.plan||[]).map((x,i)=>({...x,id:id(90+i),state:'open'})),
      connections:active.map((platform,i)=>({id:id(70+i),platform,status:'connected',consentRead:true,readThrough:'2026-12-28'})),
      posts:first?platforms.flatMap((platform,j)=>[0,1,2,3,4].map((i)=>({id:id(50+j*6+i),platform,postedAt:old.startsOn+'T10:00:00Z',
        reach:samples[platform][i],likes:null,comments:null,shares:null,hasSnapshot:true,metric:'views',observedAt:{}}))):[],
      days:first?platforms.map(platform=>({platform,value:options[platform].actual,unread:0,on:old.startsOn})):[],
      transition:{previous:first?null:{rows,asOf,items:saved.plan?.length??0},nextId:first&&saved?id(4):null,
        nextRequest:first&&saved?saved.requestId:null,options:first&&!saved?options:{},previewHash:first&&!saved?'a'.repeat(64):null}};
  };
  window.writes=[];
  const fetch=async (url,init)=>{
    const u=new URL(url,location.href),path=u.pathname.split('.').pop();
    const input=JSON.parse(init.body||u.searchParams.get('input')||'null');
    let data;
    if(path==='transitionConfirm'){
      window.writes.push(input);
      const reject=params.has('offline')&&window.writes.length===1;
      if(reject)throw new Error('offline');
      if(!previous()) localStorage.result=JSON.stringify(input);
      if(params.has('lost'))throw new Error('lost');
      data={stageId:id(4),created:true};
    }else data=read(path,input);
    return new Response(JSON.stringify({result:{data}}),{headers:{'content-type':'application/json'}});
  };
  const client=trpc.createClient({links:[httpLink({url:'/trpc',fetch})]});
  const queryClient=new QueryClient();
  function Canvas(){
    const {data:facts}=trpc.growth.summary.useQuery({businessId});
    if(!facts)return null;
    const answer=data=>({data,isFetchedAfterMount:true});
    const value={profile:answer({id:actor}),membership:answer({level:'gold'}),brands:answer(read('businesses'))};
    const brand={id:businessId,name:'陶艺手记',asOf:today,works:[],platforms:platforms.map(platform=>({platform,name:'手作'}))};
    return h(AccountReads.Provider,{value},h(GoalCanvas,{facts,view:{brand,platform:'all'},open:()=>{},onPick:()=>{}}));
  }
  createRoot(document.getElementById('root')).render(h(trpc.Provider,{client,queryClient},
    h(QueryClientProvider,{client:queryClient},h('main',{style:{maxWidth:1180,margin:'28px auto',padding:12}},
      params.has('canvas')?h(Canvas):h(History,{actor,businessId,transitions:true,readOnly:params.has('free'),back:()=>history.back()})))));
`;
let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage('', entry);
  if (process.env.STAGE_PREVIEW_PATH) writeFileSync(process.env.STAGE_PREVIEW_PATH, html);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });

async function visit(query = '') {
  const tab = await openTab(browser, html, { width: 1180 });
  tab.page.setDefaultTimeout(5000);
  await tab.page.goto(ORIGIN + '/app/workspace?' + query);
  await ui(tab.page.getByText('第 1 阶段小结')).toBeVisible();
  return tab;
}
const click = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();
const submit = async (page: Page) => {
  await click(page,'预览下一阶段');
  await click(page,'确认并开启下一阶段');
};
it('separates capped progress from actual totals and never writes when declined', async () => {
  const { page, close, errors } = await visit();
  try {
    await ui(page.getByText(/进度 73.3%/)).toContainText('还差 4,000');
    await click(page,'准备第 2 阶段');
    await page.getByLabel('采用 Instagram 建议',{exact:false}).check();
    await click(page,'预览下一阶段');
    await ui(page.getByLabel('确认前预览')).toContainText('保留基线 · 10,400');
    await ui(page.getByLabel('确认前预览')).toContainText('采用建议 · 7,500');
    await click(page,'暂不开启');
    expect(await page.evaluate(() => localStorage.result)).toBeUndefined();
    await click(page,'准备第 2 阶段');
    await submit(page);
    await ui(page.getByText('开启本阶段时确认的小结')).toBeVisible();
    await ui(page.getByText(/四周计划 · 0 项/)).toBeVisible();
    await page.reload();
    await page.getByRole('button',{name:/第 1 阶段 · 已结束/}).click();
    await click(page,'查看第 2 阶段');
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 30000);
it('previews a custom goal with one platform explicitly omitted and an optional new plan', async () => {
  const { page, close, errors } = await visit();
  try {
    await click(page,'准备第 2 阶段');
    await page.getByLabel('本段不设目标').last().check();
    await page.getByLabel('自己修改').first().check();
    await page.getByLabel('Instagram 新目标').fill('7800');
    await page.getByLabel('同时确认新计划').check();
    await click(page,'预览下一阶段');
    await ui(page.getByRole('alert')).toBeVisible();
    await page.getByLabel('题目').fill('新计划示例');
    await click(page,'预览下一阶段');
    await ui(page.getByText(/第 1 至 4 周/)).toContainText('1,950 / 1,950 / 1,950 / 1,950');
    await page.getByRole('button',{name:'返回修改'}).focus();
    await page.keyboard.press('Escape');
    await ui(page.getByLabel('题目')).toHaveValue('新计划示例');
    await submit(page);
    await ui(page.getByText(/四周计划 · 1 项/)).toBeVisible();
    await ui(page.getByText(/达标 0 \/ 1 个平台/)).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
},30000);
it.each(['offline','lost'])('checks the original intent after %s before allowing a retry', async mode => {
  const { page, close } = await visit(mode);
  try {
    await click(page,'准备第 2 阶段');
    await submit(page);
    await click(page,'查询确认结果');
    if (mode === 'offline') await click(page,'按原内容重试');
    else await ui(page.getByText('已查到上次确认，下一阶段已开启。')).toBeVisible();
    await ui(page.getByText('开启本阶段时确认的小结')).toBeVisible();
    const calls = await page.evaluate(() => (window as unknown as { writes: unknown[] }).writes);
    expect(calls.length).toBe(mode === 'offline' ? 2 : 1);
    if (mode === 'offline') expect(calls[0]).toEqual(calls[1]);
  } finally { await close(); }
},30000);
it('leaves the recap read-only after membership expiry', async () => {
  const { page, close } = await visit('free');
  try { await ui(page.getByText('准备第 2 阶段')).toHaveCount(0); } finally { await close(); }
});

it('opens from the goal canvas and returns to the new empty stage without offering the first-month template',async () => {
  const { page, errors, close } = await openTab(browser,html);
  page.setDefaultTimeout(5000);
  try {
    await page.goto(ORIGIN + '/app/workspace?canvas');
    await click(page,'查看阶段小结');
    await click(page,'准备第 2 阶段');
    await submit(page);
    await ui(page.getByText('已确认小结，下一阶段已开启。')).toBeVisible();
    await click(page,'返回目标页');
    await ui(page.getByText(/为这四周加新选题/)).toBeVisible();
    await ui(page.getByRole('button',{name:'调整 Instagram 目标'})).toBeVisible();
    await click(page,'看整个月');
    await ui(page.getByRole('dialog',{name:'四周计划'})).toBeVisible();
    await click(page,'加题');
    await page.getByLabel('题目',{exact:true}).fill('下一段第一条');
    await click(page,'预览调整');
    await ui(page.getByText('下一段第一条')).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
},30000);
