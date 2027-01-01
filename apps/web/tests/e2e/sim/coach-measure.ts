/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect } from '@playwright/test';
import { db, armFault, expectNothingFrozen, resetSim, seed } from './support';

interface Measurement { total:number; parts:Record<string,number>; forbidden:boolean; reads:string[] }

// The same account builder as the two-tabs journey, with real ownership and foreign keys in the disposable stack.
async function seedReads(actor:string){
  const sql=db();
  const fixture=readFileSync(resolve(__dirname,'../../../../../packages/db/tests/publish-monitor/fixtures.mjs'),'utf8')
    .split('export const fixtureSql = `')[1]?.split('`;')[0];
  if (!fixture) throw new Error('Missing publish-monitor account fixture');
  await sql.unsafe(fixture);
  const [plan]=await sql`update membership_plans set own_data_window_days=90 where level='gold' returning id`;
  if(!plan) await sql`insert into membership_plans(name,level,allow_fusion_review,allow_fusion_compare,library_storage_bytes,
    own_data_window_days,allow_weekly_auto_review,allow_benchmark_monitor) values('Sim Gold','gold',true,true,0,90,true,true)`;
  const doc=randomUUID(), connection=randomUUID(), post=randomUUID();
  const body='sourdough SIM_LIBRARY_BODY 酸面包发酵实验，室温和用时要一起记录。';
  const size=Buffer.byteLength(body);
  await sql`insert into library_documents(id,actor_id,request_id,kind,format,purpose,filename,status,original_bytes,text_bytes)
    values(${doc},${actor},gen_random_uuid(),'document','md','reference','notes.md','ready',${size},${size})`;
  await sql`insert into library_document_segments(document_id,actor_id,ordinal,title,body,source)
    values(${doc},${actor},0,'备课',${body},'extracted')`;
  const [{project}]=await sql<{project:string}[]>`select pm_test.member(${actor},'xiaohongshu') as project`;
  await sql`insert into social_connections(id,actor_id,business_id,account_project_id,role,source,platform,status,consent_read)
    select ${connection},actor_id,business_id,project_id,'own','manual','xiaohongshu','connected',true
    from opc_accounts where project_id=${project}`;
  await sql`insert into social_posts(id,actor_id,connection_id,source,platform_post_id,posted_at,title_excerpt)
    values(${post},${actor},${connection},'manual','bread',now()-interval '1 day','SIM_POST_TITLE 酸面包的第一课')`;
  await sql`insert into social_metric_snapshots(actor_id,connection_id,post_id,captured_on,source,metrics)
    values(${actor},${connection},${post},(now() at time zone 'UTC')::date,'manual','{"views":1234}')`;
}

test('measure actual coach transport with synthetic chat history and two reads',async({page})=>{
  test.setTimeout(360000);
  const sql=db();
  const {id,email,password}=seed().users.carol;
  const {SIM_API_URL:auth,SIM_ORIGIN:sim,SIM_BASE_URL:app}=process.env;
  for(const url of [auth,sim,app]) expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  const login=await fetch(auth+'/auth/v1/token?grant_type=password',{method:'POST',redirect:'error',
    headers:{'content-type':'application/json'},body:JSON.stringify({email,password})});
  expect(login.status).toBe(200);
  const {access_token:token}=await login.json();
  // A free chat is carried by a live positioning draft. Library admission rechecks that ownership on every read.
  const sessionId=randomUUID();
  await sql`insert into runtime_sessions(id,actor_id,scope,start_request_id,start_payload)
    values(${sessionId},${id},jsonb_build_object('kind','positioning_draft','draftId',bill2_create_draft(${id})),
      gen_random_uuid(),'{}')`;
  // Hidden history is a negative control. The simulator only records a boolean if it leaks.
  await sql`insert into session_messages(session_id,seq,role,turn_id,content,content_hash,visible)
    values(${sessionId},1,'user',1,'SIM_OUT_OF_SCOPE',repeat('a',64),false)`;
  const image=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=320;c.height=240;return c.toDataURL('image/jpeg');});
  const records=Array.from({length:180},(_,i)=>({date:(i<90?'2025':'2026')+'-'+(i%12+1),
    platform:i%2?'instagram':'youtube',views:i*100,subject:'第'+i+'期面包制作'}));
  const cases=[
    ['empty','怎么确定读者？'],
    ['title','改写这个标题：[sim:current]小店开张第一天[/sim]'],
    ['chapter','讨论这一章：[sim:detail]'+ '跨年选题「元旦」与 "糕点"。\n'.repeat(110)+'[/sim]'],
    ['script','核查完整脚本：[sim:current]'+'镜头一，展示蛋糕。\\近景\n'.repeat(430)+'[/sim]'],
    ['archive','核对旧账号的跨年发布记录：[sim:detail]'+JSON.stringify(records)+'[/sim]'],
    ['unavailable','结合图片和资料，诊断过去一年的表现。'],
    ['diagnosis','结合图片和资料，诊断过去一年的表现。'],
  ] as const;
  for(const [name,text] of cases){
    await resetSim();
    const diagnosis=name==='diagnosis' || name==='unavailable';
    if(name==='diagnosis'){
      await seedReads(id);
      for (const query of ['search:sourdough','my_posts:14']) await armFault({mode:'tool',name:'read_source',arguments:{query}});
    } else if(name==='unavailable'){
      await armFault({mode:'tool',name:'read_source',arguments:{query:'我的资料'}});
      await armFault({mode:'tool',name:'read_source',arguments:{query:'我的作品'}});
    }
    const requestId=randomUUID();
    const switches=['chat_my_posts_enabled','publish_monitor_enabled'];
    const previous=name==='diagnosis' ? await sql`select key,value from system_settings where key in ${sql(switches)}` : [];
    if(name==='diagnosis') await sql`insert into system_settings(key,value) values('chat_my_posts_enabled','true'),
      ('publish_monitor_enabled','true') on conflict(key) do update set value='true'`;
    let response:Response, events:string;
    try {
      response=await fetch(app+'/api/turn',{method:'POST',redirect:'error',
        headers:{authorization:'Bearer '+token,'content-type':'application/json'},
        body:JSON.stringify({kind:'chat',sessionId,requestId,text,...(diagnosis?{images:[image]}:{})})});
      events=await response.text();
    } finally {
      if(name==='diagnosis') for(const key of switches){
        const value=previous.find(row=>row.key===key)?.value ?? false;
        await sql`update system_settings set value=${sql.json(value)} where key=${key}`;
      }
    }
    const journal=await (await fetch(sim+'/__sim/calls')).json() as {calls:{measurement:Measurement}[];decisions:Measurement[]};
    const calls=journal.calls.map(c=>c.measurement);
    const [turn]=await sql`select close_kind,policy->>'inputBytes' as budget from turns where actor_id=${id} and request_id=${requestId}`;
    console.log('SIM_BYTES '+JSON.stringify({name,raw:Buffer.byteLength(text),budget:turn?.budget,decisions:journal.decisions,calls,
      status:response.status,closed:turn?.close_kind,error:events.match(/"code":"(TURN_[A-Z_]+)"/)?.[1]}));
    expect(response.status).toBe(200);
    expect(turn?.close_kind).toBe('completed');
    await expectNothingFrozen(id);
    expect(calls.length).toBeGreaterThan(0);
    for(const m of [...calls,...journal.decisions]){
      expect(m.forbidden).toBe(false);
      expect(Object.values(m.parts).reduce((a,b)=>a+b,0)).toBe(m.total);
    }
    if(diagnosis){
      expect(calls.every(c=>c.parts.images!>0)).toBe(true);
      expect(calls.map(c=>c.reads)).toEqual(name==='diagnosis'
        ? [[],['library'],['library','posts']]
        : [[],['unavailable'],['unavailable','unavailable']]);
    }
  }
  const query=execFileSync(process.execPath,['../../scripts/prompt-cache-audit.mjs','--task-sql'],{encoding:'utf8'});
  const receipts=await sql.unsafe(query);
  expect(receipts.some(r=>r.simulated && r.kind==='model')).toBe(true);
});
