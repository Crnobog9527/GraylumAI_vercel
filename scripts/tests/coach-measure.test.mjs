/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { measureRequest, oldAccount, projection } from '../e2e-sim/coach-measure.mjs';

test('UTF-8 on the wire, including escaping, image blocks, tool replies and forbidden evidence',()=>{
  const text='中文"\\\n';
  const raw=JSON.stringify({messages:[{role:'user',content:[{type:'text',text:'[sim:current]'+text+'[/sim]'},
    {type:'image_url',image_url:{url:'synthetic-image'}}]},{role:'tool',content:'SIM_OUT_OF_SCOPE'}]});
  const r=measureRequest(raw);
  assert.equal(r.parts.current,Buffer.byteLength(JSON.stringify(text))-2);
  assert.ok(r.parts.images>0 && r.parts.results>0);
  assert.equal(r.total,Buffer.byteLength(raw));
  assert.equal(r.forbidden,true);
  assert.doesNotMatch(JSON.stringify(r),/中文|synthetic-image|SIM_OUT_OF_SCOPE/);
});
test('old accounts: only explicitly selected projections contribute, overflow remains visible',()=>{
  const base={messages:[{role:'user',content:'诊断'}]};
  const samples=oldAccount(base);
  assert.equal(samples.full.blocked,'budget');
  assert.equal(samples.strategy.raw.detail,52000);
  for(const k of ['diagnosis','title','chapter','script']){
    const r=samples[k];
    assert.equal(r.source,'candidate');
    assert.equal(r.blocked,null);
    assert.equal(r.required+Object.values(r.increments).reduce((a,b)=>a+b,0),r.total);
  }
  const a=projection({current:'abc',detail:'SIM_OUT_OF_SCOPE'},['current'],base,400,100);
  assert.deepEqual(a.omitted,['detail']);
  assert.equal(a.forbidden,false);
  assert.equal(a.remaining,300-a.total);
  assert.equal(a.total,projection({current:'abc',detail:'x'.repeat(200000)},['current'],base).total);
});

test('only actual tool result fields prove a library or post read, in wire order',()=>{
  const hits=[{excerpt:'SIM_LIBRARY_BODY'}], posts=[{title_excerpt:'SIM_POST_TITLE'}];
  const messages=[{role:'user',content:JSON.stringify({hits,posts})},
    {role:'assistant',content:'SIM_LIBRARY_BODY SIM_POST_TITLE'},
    ...[{kind:'unavailable'},{kind:'library_search',hits:[],terms:['SIM_LIBRARY_BODY']},
      {kind:'library_search',hits},{kind:'my_posts',posts},'bad'].map(body=>({role:'tool',content:JSON.stringify(body)}))];
  const m=measureRequest(JSON.stringify({messages}));
  assert.deepEqual(m.reads,['unavailable','other','library','posts','other']);
  assert.doesNotMatch(JSON.stringify(m),/SIM_LIBRARY_BODY|SIM_POST_TITLE/);
});
