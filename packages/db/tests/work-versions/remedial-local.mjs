/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {localDb,read} from '../runtime-view-perf/local-db.mjs';
import {rpc} from '../erasure-b2a/cases.mjs';
import {erase,preview as impact} from '../content-erasure/cases.mjs';
import {seed} from '../report-finalization/cases.mjs';
import {hash,original} from '../platform-position/delivery.mjs';
import {v2} from './recovery-fixture.mjs';

export async function run(db){
  await db.query(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await db.query(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'",`gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  const f=await v2(db),{a,b,one,act,get,write}=f;
  const w=await f.create('youtube',{youtube:'video',tiktok:'video',x:'article'});
  await act(w,'tiktok','simulate');
  await act(w,'tiktok','edit',{title:'旧标题',description:'旧简介'});
  await act(w,'x','edit',{body:'旧正文'});
  await f.share(w,null,['generate']);
  const copy=await f.share(w,(await get(w,'tiktok')).id,['title','description']);
  const failures=[];
  async function scenario(name,test){
    await db.query('begin');
    try{await test();console.log('PASS',name);}
    catch(e){console.error('FAIL',name,e.message,e.where??'');failures.push(name);}
    finally{await db.query('rollback');}
  }
  async function denied(run,reason){
    await db.query('savepoint invalid');
    await assert.rejects(run(),reason);
    await db.query('rollback to invalid');
  }
  const brand=async()=>f.confirm({action:'brand',sourceId:(await f.inv()).brandId,include:[],reviewed:true,
    overrides:{fields:[{step:f.step,field:f.field,schema:f.schema,value:'新定位'}]}});
  async function publish(value){
    const report=await seed(db,'complete',0,{},{actor:a,module:f.module,skill:f.skill,revision:f.revision,base:f.base},
      [{id:'intro',title:'定位',profileKey:'summary',required:true,value}]);
    await db.query('insert into opc_draft_businesses(draft_id,business_id) values($1,$2)',[report.draft,b]);
    await f.confirm({action:'publish',executionId:report.execution,revision:0,bodyHash:hash(original),include:[]});
    return report;
  }
  const view=()=>rpc(db,'growth_target_preparation',a,b,w);
  const review=async p=>p?(await view()).targets.find(t=>t.platform===p)?.basisReview:(await view()).sharedReview;
  const detail=r=>rpc(db,'growth_basis_detail',a,{workItemId:w,businessId:b,targetId:r.targetId??null,previewHash:r.previewHash});
  async function adopt(p,fields={}){
    const r=await review(p);
    assert.ok(r?.previewHash,'missing review');
    const args={confirmed:true,previewHash:r.previewHash,requestId:randomUUID()};
    const cmd=p?await f.cmd(w,p,'rebase',fields,args):{...args,workItemId:w,manifestRevision:r.manifestRevision};
    const save=()=>p?f.save(cmd):write('shared_basis',cmd);
    const result=await save();
    assert.deepEqual(await save(),result);
    assert.ok(!await review(p));
    if(p)assert.equal(await rpc(db,'growth_platform_allowed',a,result.versionId),true);
    return result;
  }
  await scenario('new brand requires review even for unchanged packaging',async()=>{
    const id=await f.create('x',{x:'article'});
    const canvas=()=>rpc(db,'growth_work_canvas',a,b,id);
    const shared=async fields=>write('edit_shared',{workItemId:id,manifestRevision:await f.man(id),fields,
      previewHash:(await f.sharePreview(id,null)).previewHash});
    const copy={title:'相同的标题',description:'相同的简介'};
    await shared(copy);
    await act(id,'x','edit',{body:'保留平台正文'});
    await f.sync(id,[['x',['title','description'],['body']]]);
    assert.deepEqual((await canvas()).details[0].content.outdated,[]);
    await brand();
    const basis=(await canvas()).view.targets[0].basisReview;
    await act(id,'x','rebase',{},{confirmed:true,previewHash:basis.previewHash});
    const change=(await canvas()).view.sharedReview;
    await write('shared_basis',{workItemId:id,confirmed:true,manifestRevision:change.manifestRevision,previewHash:change.previewHash});
    await shared(copy);
    assert.deepEqual((await canvas()).details[0].content.outdated,['description','title']);
    await denied(()=>act(id,'x','final'),/GROWTH_VERSION_CONFLICT/);
    await f.sync(id,[['x',[],['title','description','body']]]);
    const kept=(await canvas()).details[0].content;
    assert.deepEqual(kept.outdated,[]);
    assert.equal(kept.title,copy.title);
    assert.equal(kept.description,copy.description);
    assert.equal(kept.body,'保留平台正文');
    await act(id,'x','final');
  });
  for(const oldUpdate of [false,true])await scenario('shared changes across brands, prior update='+oldUpdate,async()=>{
    const id=await f.create('x',{x:'article'});
    const canvas=()=>rpc(db,'growth_work_canvas',a,b,id);
    const shared=async fields=>write('edit_shared',{workItemId:id,manifestRevision:await f.man(id),fields,
      previewHash:(await f.sharePreview(id,null)).previewHash});
    await shared({body:'共用初稿'});
    await f.sync(id,[['x',['body'],[]]]);
    if(oldUpdate)await shared({body:'旧定位的修订'});
    await brand();
    const basis=(await canvas()).view.targets[0].basisReview;
    await act(id,'x','rebase',{},{confirmed:true,previewHash:basis.previewHash});
    const change=(await canvas()).view.sharedReview;
    await write('shared_basis',{workItemId:id,confirmed:true,manifestRevision:change.manifestRevision,previewHash:change.previewHash});
    await shared({body:'新定位版本'});
    const current=async()=>(await canvas()).details[0].content;
    assert.deepEqual((await current()).outdated,['body']);
    await denied(()=>act(id,'x','final'),/GROWTH_VERSION_CONFLICT/);
    await f.sync(id,[['x',[],['body']]]);
    assert.equal((await current()).body,'共用初稿');
    assert.deepEqual((await current()).outdated,[]);
    await act(id,'x','final');
    await shared({body:'新定位再更新'});
    assert.deepEqual((await current()).outdated,['body']);
    assert.equal((await canvas()).view.targets[0].confirmation,null);
  });
  await scenario('history on earlier binding is visible but cannot be restored or undone',async()=>{
    const t=await get(w,'x');
    const history=version=>rpc(db,'growth_platform_history',a,{businessId:b,workItemId:w,targetId:t.id,version});
    assert.equal((await history(1)).content.versionId,t.selected_id);
    await brand();
    const next=await adopt('x');
    const prior=await history(1);
    assert.equal(prior.content.body,'旧正文');
    assert.equal(Object.hasOwn(prior.content,'versionId'),false);
    assert.equal((await history(2)).content.versionId,next.versionId);
    for(const op of ['restore','undo'])await denied(()=>act(w,'x',op,{},{sourceId:t.selected_id}),/GROWTH_VERSION_CONFLICT/);
  });
  await scenario('withdraw after conversation deletion and retry the same request',async()=>{
    const t=await get(w,'x');
    await f.delChat(await f.sess(w,'x'));
    const input={workItemId:w,requestId:randomUUID(),manifestRevision:await f.man(w),platform:'x',active:false,
      goalId:t.goal_id,bindingId:t.binding_id,form:t.form,targetRevision:t.revision};
    const result=await write('target_change',input);
    assert.deepEqual(await write('target_change',input),result);
    const gone=await get(w,'x');
    assert.equal(gone.active,false);
    assert.equal(gone.selected_id,t.selected_id);
    assert.equal(gone.revision,t.revision+1);
    await f.change(w,'x',true,'article');
    assert.ok((await review('x')).reopen);
    await denied(()=>write('target_change',input),/GROWTH_NOT_FOUND/);
  });
  await scenario('derive from adopted target before shared brand confirmation',async()=>{
    await brand();
    await adopt('x');
    const t=await get(w,'x');
    for(const action of ['copy','angle','split']){
      const child={title:'独立选题'+action,primary:'x',forms:{x:'article'}};
      const {previewHash}=await rpc(db,'growth_work_preview',a,{...child,businessId:b});
      const input={workItemId:w,manifestRevision:await f.man(w),targetId:t.id,targetRevision:t.revision,requestId:randomUUID(),
        versionId:t.selected_id,action,child:{...child,previewHash}};
      const result=await write('derive_work',input);
      assert.deepEqual(await write('derive_work',input),result);
      const created=await rpc(db,'growth_work_canvas',a,b,result.workItemId);
      assert.equal(created.details[0].selectedId,null);
      assert.equal(created.view.sharedReview,null);
      assert.ok(await review(null));
    }
  });
  await scenario('separate original and short titles on a planned work',async()=>{
    const {workItemId}=await f.open(await f.prepare(f.input));
    const data=await rpc(db,'growth_work_canvas',a,b,workItemId);
    assert.equal(data.originalTitle,'题'.repeat(187));
    assert.equal(data.title,f.input.title);
    await act(workItemId,'instagram','edit',{body:'用短标题'});
    assert.equal((await rpc(db,'growth_work_canvas',a,b,workItemId)).details.find(d=>d.content).content.title,data.title);
  });
  await scenario('reopen adopted X while shared still awaits separate brand confirmation',async()=>{
    await brand();
    await adopt('x');
    const original=await get(w,'x');
    const deletedSessionId=await f.sess(w,'x');
    await f.delChat(deletedSessionId);
    const before=await view();
    const args={workItemId:w,manifestRevision:before.manifestRevision,deletedSessionId,requestId:randomUUID()};
    const reopened=await write('reopen_session',args);
    assert.deepEqual(await write('reopen_session',args),reopened);
    assert.equal(await f.sess(w,'x'),reopened.sessionId);
    assert.notEqual(reopened.sessionId,deletedSessionId);
    const after=await get(w,'x');
    assert.equal(after.selected_id,original.selected_id);
    assert.equal(after.batch,original.batch);
    assert.ok(await review(null));
    assert.ok(!await review('x'));
    assert.equal(await rpc(db,'growth_platform_allowed',a,after.selected_id),true);
  });
  await scenario('refuse reopening shared conversation on obsolete brand',async()=>{
    await brand();
    const deletedSessionId=await f.sess(w,'shared');
    await f.delChat(deletedSessionId);
    const before=await view();
    await denied(()=>write('reopen_session',{workItemId:w,manifestRevision:before.manifestRevision,deletedSessionId}),
      /GROWTH_VERSION_CONFLICT/);
    assert.deepEqual(await view(),before);
  });
  for(const first of [true,false]){
    await scenario('deleted sync source, brand first='+first,async()=>{
      await f.sync(w,[['x',['description'],['title','body']]]);
      if(first)await brand();
      await erase(db,{actor:a},'content',copy.copyId);
      if(!first)await brand();
      const r=await review('x');
      assert.equal(r.available,false);
      for(const patch of [{},{title:'空'}])await denied(()=>adopt('x',patch),/GROWTH_(INPUT_INVALID|NOT_FOUND)/);
      const v=await adopt('x',{body:'新正文'});
      assert.deepEqual(await one('select body,description,shared_copy_id,assets from growth_platform_versions where id=$1',v.versionId),
        {body:'新正文',description:'',shared_copy_id:null,assets:[]});
    });
    for(const p of ['x','tiktok',null])await scenario('deleted chat '+(p??'shared')+', change first='+first,async()=>{
      const sid=await f.sess(w,p??'shared');
      const change=p==='tiktok'?()=>f.confirm({action:'bind',mode:'follow',accountId:f.tt}):brand;
      if(first)await change();
      await f.delChat(sid);
      if(!first)await change();
      assert.equal((await review(p))?.reopen,true);
      await adopt(p,p==='x'?{body:'新正文'}:{});
      assert.ok(await rpc(db,'growth_session_read_source',a,await f.sess(w,p??'shared')));
      assert.equal(await rpc(db,'growth_session_read_source',a,sid),null);
      if(!p)await f.share(w,null,['generate']);
    });
  }
  await scenario('old independent positioning conversation deleted',async()=>{
    const {sid}=await one(`select d.session_id sid from growth_strategy_bindings l join artifact_versions v on v.id=l.effective_version_id
      join opc_drafts d on d.project_id=v.project_id where l.id=$1`,(await get(w,'tiktok')).binding_id);
    await f.confirm({action:'bind',mode:'follow',accountId:f.tt});
    await f.delChat(sid);
    const r=await review('tiktok');
    assert.ok(r && (await detail(r)).changes.every(c=>c.before===null));
    await adopt('tiktok');
  });
  for(const kind of ['artifact','chat'])await scenario('adopted brand '+kind+' deleted',async()=>{
    const old=await publish('已删除的定位');
    await adopt(null);
    await publish('全新定稿');
    if(kind==='artifact')await erase(db,{actor:a},kind,old.project);
    else await f.delChat(old.session);
    const r=await review(null);
    assert.ok(r && (await detail(r)).changes.every(c=>c.before===null));
    await adopt(null);
    await f.share(w,null,['generate']);
  });
  await scenario('retained text after change of basis',async()=>{
    const old=await publish('旧定位');
    await adopt('x');
    await act(w,'x','edit',{body:'沿用稿件'});
    await publish('新定稿');
    const saved=await adopt('x');
    const punctuation=await act(w,'x','edit',{body:'沿用稿件。'});
    const before=await impact(db,{actor:a},'artifact',old.project);
    const kept=before.affectedSources.find(x=>x.id===saved.versionId);
    assert.equal(kept?.kind,'retained_basis');
    assert.equal(kept.workTitle,'直建');
    assert.equal(before.affectedSources.find(x=>x.id===punctuation.versionId)?.kind,'retained_revision');
    await erase(db,{actor:a},'artifact',old.project,before.previewHash);
    assert.equal((await one('select body from growth_platform_versions where id=$1',saved.versionId)).body,'沿用稿件');
  });
  await scenario('withdrawn target requires explicit review on return',async()=>{
    await f.change(w,'x',false,'article');
    await brand();
    await adopt(null);
    await f.change(w,'x',true,'article');
    await adopt('x');
  });
  for(const changed of [false,true])await scenario('rejoin after deleting conversation, change='+changed,async()=>{
    const old=await get(w,'x');
    await f.change(w,'x',false,'article');
    await f.delChat(old.target_session_id);
    if(changed){await brand();await adopt(null);}
    const cmd={workItemId:w,platform:'x',form:'article',active:true,targetRevision:(await get(w,'x')).revision,
      bindingId:(await f.inv()).accounts.find(t=>t.platform==='x').bindingId,goalId:null,requestId:randomUUID(),manifestRevision:await f.man(w)};
    const joined=await write('target_change',cmd);
    assert.deepEqual(await write('target_change',cmd),joined);
    assert.equal((await get(w,'x')).target_session_id,old.target_session_id);
    assert.equal((await review('x')).reopen,true);
    await denied(()=>adopt('x'),/GROWTH_NOT_FOUND|GROWTH_INPUT_INVALID/);
    await adopt('x',{body:'重新开始'});
    assert.notEqual((await get(w,'x')).target_session_id,old.target_session_id);
  });
  await scenario('rejoin after deleting old positioning',async()=>{
    const t=await get(w,'tiktok');
    const {sid}=await one(`select d.session_id sid from growth_strategy_bindings l join artifact_versions v on v.id=l.effective_version_id
      join opc_drafts d on d.project_id=v.project_id where l.id=$1`,t.binding_id);
    await f.change(w,'tiktok',false,'video');
    await f.confirm({action:'bind',mode:'follow',accountId:f.tt});
    await f.delChat(sid);
    await f.change(w,'tiktok',true,'video');
    assert.equal((await review('tiktok')).oldAvailable,false);
    await adopt('tiktok');
  });
  await scenario('locked history is read only and checked per request',async()=>{
    await act(w,'x','final');
    await f.fire(await f.conf(w,'x'));
    const key={businessId:b,workItemId:w,targetId:(await get(w,'x')).id,version:1};
    const read=(patch={},actor=a)=>rpc(db,'growth_platform_history',actor,{...key,...patch});
    assert.equal((await read()).content.body,'旧正文');
    assert.equal((await read({version:2})).content.status,'final');
    await denied(()=>read({},randomUUID()),/GROWTH_NOT_FOUND/);
    await denied(()=>read({targetId:randomUUID()}),/GROWTH_NOT_FOUND/);
    await denied(()=>read({version:3}),/GROWTH_NOT_FOUND/);
    await denied(()=>read({actor:a}),/GROWTH_INPUT_INVALID/);
    await f.delChat(await f.sess(w,'x'));
    assert.equal((await read()).content,null);
    assert.equal((await view()).targets.find(r=>r.platform==='x').reason,'pending');
    for(const role of ['anon','authenticated','service_role']){
      const row=await one("select has_function_privilege($1,'public.growth_platform_history(uuid,jsonb)','EXECUTE') ok",role);
      assert.equal(row.ok,false);
    }
  });
  await scenario('pending attempt remains locked',async()=>{
    await act(w,'x','final');
    await f.fire(await f.conf(w,'x'));
    await brand();
    assert.ok(!await review('x'));
    await denied(()=>act(w,'x','rebase',{body:'重写'},{confirmed:true,previewHash:'0'.repeat(64)}),/GROWTH_TARGET_PUBLISHED/);
  });
  await scenario('legacy linked post',async()=>{
    const ac=await one('select revision,account_key as account from opc_accounts where project_id=$1',f.x);
    const {n}=await one('select coalesce(max(version),0) n from opc_plans where draft_id=$1',f.draft);
    const {planId}=await rpc(db,'opc_save_plan',a,f.draft,randomUUID(),n,(await f.inv()).brandId,JSON.stringify([
      {id:randomUUID(),title:'旧计划',brief:'按已确认定位取材',day:f.day,platform:'x',account:ac.account,contentType:'article'}]));
    const [{workItemId}]=await rpc(db,'opc_handoff_b1',a,f.draft,randomUUID(),planId,JSON.stringify([
      {platform:'x',account:ac.account,expectedRevision:ac.revision}]));
    const preview=()=>rpc(db,'growth_legacy_preview',a,b,workItemId);
    const before=await preview();
    assert.equal(before.reason,null);
    await db.query(`insert into opc_publication_ui(actor_id,work_item_id,planned_date) values($1,$2,$3)
      on conflict(actor_id,work_item_id) do update set planned_date=excluded.planned_date`,[a,workItemId,f.day]);
    const dated=await preview();
    const conn=randomUUID();
    await db.query(`insert into social_connections(id,actor_id,business_id,account_project_id,platform,role,source,status,profile_ref)
      values($1,$2,$3,$4,'x','own','manual','connected',$5)`,[conn,a,b,f.x,'ref-'+conn]);
    const post=await one(`insert into social_posts(actor_id,connection_id,source,platform_post_id,post_url,posted_at)
      values($1,$2,'manual','p1','https://example.com/p1',now()) returning id`,a,conn);
    await rpc(db,'publish_monitor_link_post',a,post.id,workItemId);
    const current=await preview();
    assert.equal(current.reason,'history-locked');
    assert.equal(dated.plannedDate,f.day);
    assert.notEqual(before.previewHash,dated.previewHash);
    assert.equal(await rpc(db,'growth_target_locked',workItemId,'x'),true);
    for(const {previewHash} of [before,dated,current])await denied(()=>write('map_direct',{workItemId,confirmed:true,previewHash}),/GROWTH_VERSION_CONFLICT/);
  });
  assert.deepEqual(failures,[]);
}
if(process.argv[1]===import.meta.filename){
  const env=await localDb();
  try{await run(env.client);}finally{await env.close();}
}
