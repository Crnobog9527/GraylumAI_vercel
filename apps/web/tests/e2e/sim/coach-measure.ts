/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { db, armFault, expectNothingFrozen, resetSim, seed } from './support';

interface Measurement { total:number; parts:Record<string,number>; forbidden:boolean; toolResults:number }

test('measure actual coach transport with synthetic chat history and two reads',async({page})=>{
  test.setTimeout(360000);
  const sql=db();
  const {id,email,password}=seed().users.alice;
  const {SIM_API_URL:auth,SIM_ORIGIN:sim,SIM_BASE_URL:app}=process.env;
  for(const url of [auth,sim,app]) expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  const login=await fetch(auth+'/auth/v1/token?grant_type=password',{method:'POST',redirect:'error',
    headers:{'content-type':'application/json'},body:JSON.stringify({email,password})});
  expect(login.status).toBe(200);
  const {access_token:token}=await login.json();
  const sessionId=randomUUID();
  await sql`insert into runtime_sessions(id,actor_id,scope,start_request_id,start_payload)
    values(${sessionId},${id},'{"kind":"free_chat"}',gen_random_uuid(),'{}')`;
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
    ['diagnosis','结合图片和资料，诊断过去一年的表现。'],
  ] as const;
  for(const [name,text] of cases){
    await resetSim();
    if(name==='diagnosis'){
      await armFault({mode:'tool',name:'read_source',arguments:{query:'我的资料'}});
      await armFault({mode:'tool',name:'read_source',arguments:{query:'我的作品'}});
    }
    const requestId=randomUUID();
    const response=await fetch(app+'/api/turn',{method:'POST',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:JSON.stringify({kind:'chat',sessionId,requestId,text,...(name==='diagnosis'?{images:[image]}:{})})});
    const events=await response.text();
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
    if(name==='diagnosis'){
      expect(calls.some(c=>c.parts.images!>0)).toBe(true);
      expect(calls.some(c=>c.toolResults>=2)).toBe(true);
    }
  }
  const query=execFileSync(process.execPath,['../../scripts/prompt-cache-audit.mjs','--task-sql'],{encoding:'utf8'});
  const receipts=await sql.unsafe(query);
  expect(receipts.some(r=>r.simulated && r.kind==='model')).toBe(true);
});
