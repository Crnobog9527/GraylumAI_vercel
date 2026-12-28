/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {localDb,read} from '../runtime-view-perf/local-db.mjs';
import {erase,preview} from '../content-erasure/cases.mjs';
import {rpc} from '../erasure-b2a/cases.mjs';
import {randomUUID} from 'node:crypto';
import {v2} from './recovery-fixture.mjs';

export async function run(db) {
  await db.query(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await db.query(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'",`gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  const f=await v2(db), {one,act,get,write,media,receipt,resolve,share}=f;
  const owner={actor:f.a};
  const failures=[];
  async function test(name,check) {
    await db.query('begin');
    try {await check();await db.query('set constraints all immediate');console.log('PASS',name);}
    catch(e){console.error('FAIL',name,e.message,e.where??e.stack);failures.push(name);}
    finally{await db.query('rollback');}
  }
  async function removeMedia(id) {
    await db.query('set local role service_role');
    await db.query('select library_delete($1,$2,false,false,false)',[f.a,id]);
    await db.query('reset role');
  }
  const reopen=async(w,p)=>{
    const sid=await f.sess(w,p);
    await f.delChat(sid);
    await write('reopen_session',{workItemId:w,manifestRevision:await f.man(w),deletedSessionId:sid});
  };
  const publish=async(w,p)=>{
    await act(w,p,'final');
    return (await f.fire(await f.conf(w,p))).publicationId;
  };
  const w=await f.create('youtube',{youtube:'video',instagram:'image_text',tiktok:'video',x:'article'});
  const root=await act(w,'youtube','simulate');
  const video=await media(w,'youtube');
  await act(w,'youtube','edit',{title:'自己的标题'},{assets:[video]});
  const first=await media(w,'instagram'),second=await media(w,'instagram',2);
  await act(w,'instagram','edit',{body:'图文'},{assets:[first,second]});
  await act(w,'x','edit',{body:'我的文字'});
  await act(w,'tiktok','simulate');
  await act(w,'tiktok','edit',{title:'共用题',description:'共用简介'});
  const tt=await get(w,'tiktok');
  await share(w,null,['generate']);
  const shared=await share(w,tt.id,['title','description']);
  const version=id=>one('select * from growth_platform_versions where id=$1',id);
  await test('replace deleted video',async()=>{
    await removeMedia(video.id);
    const replacement=await media(w,'youtube');
    const saved=await act(w,'youtube','edit',{},{assets:[replacement]});
    assert.deepEqual((await version(saved.versionId)).assets,[replacement]);
    assert.equal((await version(saved.versionId)).title,'自己的标题');
  });
  await test('delete one slide',async()=>{
    await removeMedia(second.id);
    const saved=await act(w,'instagram','edit',{},{assets:[first]});
    assert.deepEqual((await version(saved.versionId)).assets,[first]);
    await f.sharePreview(w,(await get(w,'instagram')).id);
  });
  const revoke=()=>db.query('update library_item_scopes set revision=revision+1,access_revision=access_revision+1 where source_id=$1',[video.id]);
  for(const action of ['restore','clear'])await test(action+' after permission change',async()=>{
    await revoke();
    const saved=action==='restore'?await act(w,'youtube','restore',{},{sourceId:root.versionId}):await act(w,'youtube','edit',{},{assets:[]});
    assert.deepEqual((await version(saved.versionId)).assets,[]);
  });
  await test('reopen and regenerate target',async()=>{
    await reopen(w,'tiktok');
    const next=await act(w,'tiktok','simulate');
    const row=await version(next.versionId);
    assert.equal(row.root_id,row.id);assert.equal(row.previous_id,tt.selected_id);
    assert.notEqual(row.title,'共用题');assert.equal(row.description,'');
    await act(w,'tiktok','edit',{title:'重写'});await act(w,'tiktok','final');
  });
  await test('reopen and regenerate shared root',async()=>{
    await reopen(w,'shared');
    assert.equal((await f.sharePreview(w,null)).needsRoot,true);
    await share(w,null,['generate']);
    assert.equal((await f.sharePreview(w,null)).needsRoot,false);
  });
  await test('replace deleted shared packaging',async()=>{
    await erase(db,owner,'content',shared.copyId);
    assert.equal((await f.sharePreview(w,null)).copyId,null);
    assert.notEqual((await share(w,tt.id,['title'])).copyId,shared.copyId);
  });
  for(const reason of ['asset','target','brand'])await test('resolve after '+reason,async()=>{
    const pid=await publish(w,'youtube');
    if(reason==='asset')await revoke();
    else await f.delChat(reason==='brand'?f.session:await f.sess(w,'youtube'));
    await resolve(w,pid,'unknown');
    assert.equal((await receipt(pid)).lockReason,'unknown');
    if(reason==='asset')await resolve(w,pid,'cancel');
    const state={asset:'cancelled',target:'published',brand:'failed'}[reason];
    await resolve(w,pid,state);
    const result=await receipt(pid);
    assert.equal(result.state,state);assert.ok(result.resolvedAt);
    for(const key of ['body','assets','description','title'])assert.ok(!(key in result));
  });
  for(const kind of ['work','brand'])await test('stop all sessions on '+kind,async()=>{
    const sid=await f.sess(w,'x');
    const policy={q:1,uTurnUsd:0,gCredits:0,minCredits:0,historyItems:20,limits:{model:1,paidTools:0,freeTools:0,decisions:0},
      stopLoss:{limitUsd:1000,p:1,poolSize:1,uFastUsd:1,uBigUsd:1}};
    const compare=()=>rpc(db,'turn_open',f.a,sid,randomUUID(),'compare',policy,null);
    await db.query('savepoint live');assert.ok((await compare()).turnId);await db.query('rollback to live');
    if(kind==='work')await rpc(db,'opc_work_ui_change',f.a,randomUUID(),w,1,'delete',null);
    else await rpc(db,'opc_business_archive',f.a,f.b);
    await db.query('savepoint denied');
    await assert.rejects(compare(),/TURN_SESSION_DENIED/);await db.query('rollback to denied');
    await assert.rejects(rpc(db,'turn_open',f.a,sid,randomUUID(),'chat',{...policy,billing:'actual',gCredits:undefined,
      overdraftCredits:0,continueOf:1},null),/TURN_SESSION_DENIED/);await db.query('rollback to denied');
  });
  await test('invalid calendar date',async()=>{
    await act(w,'x','final');
    const req=await f.conf(w,'x',{kind:'schedule',schedule:{zone:'UTC',local:'2099-02-30T10:00',utc:'2099-02-30T10:00:00Z'}});
    await db.query('savepoint invalid');
    await assert.rejects(f.fire(req),/GROWTH_INPUT_INVALID/);await db.query('rollback to invalid');
  });
  for(const reason of ['asset','conversation','brand change'])await test('published status after '+reason,async()=>{
    const pid=await publish(w,'youtube');await resolve(w,pid,'published');
    if(reason==='asset')await revoke();
    else if(reason==='conversation')await reopen(w,'youtube');
    else await f.confirm({action:'brand',sourceId:(await f.inv()).brandId,include:[],reviewed:true,
      overrides:{fields:[{step:f.step,field:f.field,schema:f.schema,value:'新定位'}]}});
    const result=await receipt(pid);
    assert.equal(result.state,'published');assert.equal(result.lockReason,'published');
    if(reason==='brand change')assert.equal(result.title,'自己的标题');
    else assert.equal(result.contentUnavailable,true);
  });
  await test('no orphan after report erasure',async()=>{
    const pid=await publish(w,'x');await erase(db,owner,'artifact',f.project);
    assert.equal(await f.pub(pid),undefined);
  });
  for(const k of ['content','artifact'])for(const mode of ['full','partial','resubmit'])await test('rewrite '+k+' '+mode,async()=>{
    const full=mode==='full';
    const item=await f.create('youtube',{youtube:'video',tiktok:'video'});
    for(const p of ['youtube','tiktok']) await act(item,p,'simulate');
    await act(item,'tiktok','edit',{title:'共同标题',description:'共同简介'});
    await share(item,null,['generate']);
    const copy=await share(item,(await get(item,'tiktok')).id,['title','description']);
    await f.sync(item,[['youtube',['title','description'],['body']]]);
    await act(item,'youtube','edit',{title:'新标题',body:'独立重写',...(full?{description:'独立简介'}:mode==='resubmit'?{description:' 共同简介 '}:{})});
    await act(item,'youtube','edit',{},{assets:[await media(item,'youtube')]});
    const pid=await publish(item,'youtube');await resolve(item,pid,'published');
    const id=k==='content'?copy.copyId:f.tt;
    const before=await preview(db,owner,k,id);
    const kept=before.affectedSources.filter(x=>x.kind==='retained_rewrite'&&x.workItemId===item&&x.platform==='youtube');
    assert.deepEqual(kept.map(x=>x.version).sort(),full?[3,4,5]:[]);
    assert.equal(before.affectedSources.some(x=>x.kind==='shared_version'&&x.id===copy.copyId&&x.part==='copy'),k==='artifact');
    const hit=before.affectedSources.filter(x=>x.kind==='platform_version'&&x.workItemId===item&&x.platform==='youtube');
    await erase(db,owner,k,id,before.previewHash);
    const result=await receipt(pid);
    assert.equal(result.state,'published');assert.equal(result.body,full?'独立重写':undefined);
    assert.deepEqual(hit.map(x=>x.version).sort(),full?[2]:[2,3,4,5]);
    assert.equal(hit.some(x=>x.published),!full);
    if(full)assert.equal(result.description,'独立简介');
  });
  for(const mode of ['brand','bind'])await test('remove after '+mode,async()=>{
    const p=mode==='brand'?'x':'tiktok',target=await get(w,p);
    const change={action:mode,reviewed:true,overrides:{fields:[{step:f.step,field:f.field,schema:f.schema,value:'新依据'}]}};
    await f.confirm({...change,...(mode==='brand'?{sourceId:(await f.inv()).brandId,include:[]}:{accountId:f.tt,mode:'independent'})});
    await f.change(w,p,false,target.form,{bindingId:target.binding_id});
    assert.equal((await get(w,p)).active,false);
  });
  await test('secondary account deletion withdraws trial',async()=>{
    const item=(await f.open(await f.prepare(f.input))).workItemId;
    const before=await preview(db,owner,'artifact',f.ig);
    await erase(db,owner,'artifact',f.ig,before.previewHash);
    assert.equal((await one('select state from growth_tries where id=$1',f.tr)).state,'withdrawn');
    assert.ok(before.affectedSources.some(x=>x.kind==='trial'&&x.id===f.tr&&x.platform==='instagram'));
    const t=await get(item,'tiktok');
    const pub=await one("insert into growth_publications(actor_id,business_id,work_item_id,platform,source,state,published_at) values($1,$2,$3,'tiktok','manual','published',now()) returning id",f.a,f.b,w);
    await write('decide_review',{expectedPublicationRevision:1,decision:'accepted',publicationId:pub.id,variable:'opening',change:'换个开头',metric:'views',basis:{watchedVideo:false},
      target:{kind:'work',id:item,proof:{manifestRevision:await f.man(item),targetId:t.id,targetRevision:t.revision,
        selectedId:null,contentVersionId:null,copyVersionId:null}}});
  });
  assert.deepEqual(failures,[]);
}
if(process.argv[1]===import.meta.filename){
  const env=await localDb();
  try {await run(env.client);} finally {await env.close();}
}
