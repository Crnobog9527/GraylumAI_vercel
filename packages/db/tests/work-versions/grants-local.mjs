/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import { localDb, read } from '../runtime-view-perf/local-db.mjs';
import { rpc } from '../erasure-b2a/cases.mjs';
import { v2 } from './recovery-fixture.mjs';

const env = await localDb();
const db = env.client;
try {
  await db.query(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await db.query(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'",`gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  const f = await v2(db);
  const { a, b, one } = f;
  async function service(name,...args) {
    await db.query('set role service_role');
    try { return await rpc(db,name,...args); }
    finally { await db.query('reset role').catch(error => { if(error.code!=='25P02') throw error; }); }
  }
  const grant = p => rpc(db, 'library_grant_write', a, p);
  const lookup = p => rpc(db, 'library_grant_receipt', a, p.requestId);
  const scope = did => one('select * from library_item_scopes where actor_id=$1 and document_id=$2', a, did);
  const seed = async kind => (await one(`insert into library_documents(actor_id,request_id,kind,purpose,status,original_bytes)
    values($1,$2,$3,'authored','ready',100) returning id`, a, id(), kind)).id;
  for (const role of ['service_role', 'anon', 'authenticated']) {
    assert.equal((await one(`select count(*)::int n from pg_proc where proname like 'library_grant_%'
      and has_function_privilege($1,oid,'execute')`, role)).n, 0);
  }
  const spare = (await one("insert into opc_businesses(actor_id,name) values($1,'临时品牌') returning id",a)).id;
  const contested = {kind:'scope',businessId:spare,requestId:id(),id:await seed('image'),version:1,revision:0,mode:'shared',targets:{}};
  const peer = new db.constructor({connectionString:'postgres://postgres@'+env.address+'/perf'});
  await peer.connect();
  try {
    const result = await Promise.allSettled([grant(contested),rpc(peer,'library_grant_write',a,{...contested,requestId:id()})]);
    assert.deepEqual(result.map(r=>r.status).sort(),['fulfilled','rejected']);
    assert.match(result.find(r=>r.status==='rejected').reason.message,/GROWTH_VERSION_CONFLICT/);
    assert.equal(Number((await scope(contested.id)).revision),1);
  } finally { await peer.end(); }
  await db.query('delete from opc_businesses where actor_id=$1 and id=$2',[a,spare]);
  assert.equal(await one('select id from opc_businesses where id=$1',spare),undefined);
  assert.equal((await scope(contested.id)).detached,true);
  const ownerRead = async did => assert.equal((await service('library_document_read',a,did)).id,did);
  await ownerRead(contested.id);
  console.log('PASS concurrent revisions and business removal');
  const article = await seed('document');
  const manage = () => rpc(db,'library_grant_page',a,{});
  const change = {kind:'scope',businessId:b,requestId:id(),id:article,version:1,revision:0,mode:'shared',targets:{}};
  assert.equal((await manage()).items.find(i => i.id===article).businessId,null);
  await grant(change);
  assert.equal((await manage()).items.find(i => i.id===article).businessId,b);
  await grant({...change,requestId:id(),mode:'archive',revision:1});
  assert.equal((await manage()).items.find(i => i.id===article).archived,true);
  await ownerRead(article);
  await grant({...change,requestId:id(),revision:2});
  await service('library_purpose',a,article,'reference');
  assert.equal((await scope(article)).detached,false);
  assert.equal((await manage()).items.find(i => i.id===article).reference,true);
  assert.equal((await one("select id from library_readable_documents($1,'free',null,null,null,$2)",a,article)).id,article);
  assert.equal(await one('select id from voice_samples($1,$2) where id=$3',a,b,article),undefined);
  await service('library_purpose',a,article,'authored');
  assert.equal((await scope(article)).access_mode,'shared');
  await ownerRead(article);
  console.log('PASS explicit article scope, archive, restore, purpose change');
  const privateId = await seed('image');
  await grant({...change,id:privateId,requestId:id(),mode:'private'});
  await ownerRead(privateId);
  const {ig} = f;
  const connection = await one(`insert into social_connections(actor_id,business_id,account_project_id,platform,role,status,consent_read,source)
    values($1,$2,$3,'instagram','own','connected',true,'manual') returning id`,a,b,ig);
  const targetId = await seed('image');
  await grant({...change,id:targetId,requestId:id(),mode:'targets',targets:{[ig]:'instagram'}});
  const previous = await scope(targetId);
  const providerAccountId = 'pfm_' + id().slice(0,8);
  const externalId = 'a'.repeat(16) + '.' + a.replaceAll('-','');
  const request = await one(`insert into social_connect_requests(actor_id,business_id,target_account_project_id,
    platform,state,permissions,candidate_provider_ids,external_id,confirm_expires_at,consumed_at,expires_at)
    values($1,$2,$3,'instagram','pending_confirm','{posts}',array[$4],$5,now()+interval '10 min',now(),now()+interval '10 min') returning id`,
    a,b,ig,providerAccountId,externalId);
  const connected = await service('publish_monitor_connect_confirm',a,request.id,providerAccountId,true,
    {providerAccountId,externalId,platform:'instagram',status:'connected'});
  assert.equal(connected.connectionId,connection.id);
  assert.equal((await one('select source from social_connections where id=$1',connection.id)).source,'postforme');
  assert.deepEqual(await scope(targetId),previous);
  await db.query('begin');
  try {
    await db.query("update social_connections set provider_account_id='another_id' where id=$1",[connection.id]);
    assert.equal((await scope(targetId)).access_mode,'private');
  } finally { await db.query('rollback'); }
  console.log('PASS manual connection upgrade keeps grants, replacing a linked account narrows them');
  for(const status of ['reauth_required','connected','reauth_required']){
    await db.query('update social_connections set status=$2 where id=$1',[connection.id,status]);
    assert.deepEqual(await scope(targetId),previous);
  }
  await db.query('delete from social_connections where id=$1',[connection.id]);
  assert.equal((await scope(targetId)).access_mode,'private');
  assert.deepEqual((await scope(targetId)).targets,{});
  console.log('PASS private owner read, temporary reauthorization and disconnection');
  await db.query("update system_settings set value='true' where key='library_upload_enabled'");
  await db.query(`insert into membership_plans(name,level,allow_fusion_review,allow_fusion_compare,library_storage_bytes)
    values('Gold','gold',true,true,500000000) on conflict(level) do update set library_storage_bytes=500000000`);
  await db.query('grant execute on function library_image_upload(uuid,jsonb) to service_role');
  const image = {requestId:id(),filename:'4k.png',format:'png',contentType:'image/png',bytes:12000000,digest:'a'.repeat(64)};
  const publish = () => service('library_image_upload',a,{...image,op:'publish',width:3840,height:2160});
  const {documentId} = await service('library_image_upload',a,{...image,op:'begin'});
  assert.equal((await publish()).status,'ready');
  assert.equal(await scope(documentId),undefined);
  for (const [platform, form, kind] of [['instagram','image_text','image'], ['youtube','video','video']]) {
    const workItemId = await f.create(platform, { [platform]: form });
    if (kind === 'video') await f.act(workItemId, platform, 'simulate');
    const target = await f.get(workItemId, platform);
    const pageKey = { businessId:b, workItemId, targetId:target.id };
    const page = () => rpc(db, 'library_grant_page', a, pageKey);
    const ids = kind === 'video' ? [await seed(kind)] : [documentId, await seed(kind)];
    const list = await page();
    assert.equal(list.items.filter(x => ids.includes(x.id) && !x.businessId).length, ids.length);
    await assert.rejects(rpc(db, 'library_grant_page', id(), pageKey), /GROWTH_NOT_FOUND/);
    await assert.rejects(rpc(db, 'library_grant_page', a, {...pageKey,businessId:id()}), /GROWTH_NOT_FOUND/);
    const assets = ids.map((did,i) => ({ id:did, order:i+1, source:'library', version:1, accessRevision:1,
      accountId:target.account_project_id, platform, usage:kind==='video'?'finished_video':'slide' }));
    const claims = ids.map(did => ({ id:did, revision:0, version:1 }));
    const p = { ...await f.cmd(workItemId, platform, 'edit', kind==='image'?{body:'陶艺'}:{}, {assets}), kind:'media', claims };
    await assert.rejects(grant({...p,assets:[{...assets[0],accountId:id()},...assets.slice(1)]}), /GROWTH_MEDIA_REQUIRED/);
    await assert.rejects(grant({...p,assets:[{...assets[0],order:2},...assets.slice(1)]}), /GROWTH_MEDIA_REQUIRED/);
    for (const did of ids) assert.equal(await scope(did), undefined);
    assert.equal(await lookup(p), null);
    const saved = await grant(p);
    if (kind==='image') {
      const assigned = await scope(documentId);
      assert.equal(assigned.business_id,b);
      assert.equal(assigned.access_mode,'targets');
      assert.equal((await publish()).status,'ready');
      assert.deepEqual(await scope(documentId),assigned);
      console.log('PASS unassigned production image visible in picker, confirmed once and preserved across retries');
    }
    assert.deepEqual(await lookup(p), saved);
    assert.deepEqual(await grant(p), saved);
    await assert.rejects(grant({...p,fields:{title:'变更'}}), /GROWTH_REQUEST_REUSED/);
    const purposeRoundTrip = async (readContent, unavailable) => {
      const original = await readContent();
      assert.ok(original);
      await db.query('begin');
      try {
        await service('library_purpose',a,ids[0],'reference');
        assert.equal(await unavailable(),true);
        await service('library_purpose',a,ids[0],'authored');
        assert.deepEqual(await readContent(),original);
        const restored = await scope(ids[0]);
        assert.equal(Number(restored.revision),3);
        assert.equal(Number(restored.access_revision),1);
      } finally { await db.query('rollback'); }
    };
    const draft = async () => (await rpc(db,'growth_work_canvas',a,b,workItemId)).details[0].content;
    await purposeRoundTrip(draft,async () => (await draft())===null);
    const detach = {kind:'scope',businessId:b,requestId:id(),id:ids[0],version:1,revision:1,mode:'detach',targets:{}};
    await assert.rejects(grant({...detach,revision:0}), /GROWTH_VERSION_CONFLICT/);
    await db.query('begin');
    try {
      await grant(detach);
      const view = await rpc(db,'growth_work_canvas',a,b,workItemId);
      assert.equal(view.details[0].canReplaceMedia,true);
      assert.equal(view.details[0].content,null);
      await assert.rejects(f.act(workItemId,platform,'final'), /GROWTH_MEDIA_REQUIRED|GROWTH_NOT_FOUND/);
    } finally { await db.query('rollback'); }
    await f.act(workItemId,platform,'final');
    const { publicationId } = await f.fire(await f.conf(workItemId,platform));
    assert.deepEqual((await f.receipt(publicationId)).assets,assets);
    const snapshot = () => one('select * from growth_target_snapshots where publication_id=$1',publicationId);
    const before = await snapshot();
    await purposeRoundTrip(() => f.receipt(publicationId),async () => (await f.receipt(publicationId)).contentUnavailable);
    assert.deepEqual(await snapshot(),before);
    console.log('PASS',form,'original draft and submitted receipt recover after purpose correction');
    assert.deepEqual(await grant(detach),{revision:2});
    assert.deepEqual(await lookup(detach),{revision:2});
    assert.deepEqual(await snapshot(),before);
    assert.equal((await f.receipt(publicationId)).contentUnavailable,true);
    assert.equal((await scope(ids[0])).detached,true);
    await ownerRead(ids[0]);
    await db.query('set role service_role');
    try { await rpc(db,'library_delete',a,ids[0]); } finally { await db.query('reset role'); }
    await assert.rejects(service('library_document_read',a,ids[0]), /LIBRARY_NOT_FOUND/);
    await assert.rejects(lookup(p), /GROWTH_NOT_FOUND/);
    await assert.rejects(lookup(detach), /GROWTH_NOT_FOUND/);
    assert.equal(await scope(ids[0]),undefined);
    console.log('PASS',form,'atomic authorization, replay, draft, submit, revoke, delete');
  }
} finally { await env.close(); }
