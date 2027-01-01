/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import { localDb, read } from '../runtime-view-perf/local-db.mjs';
import { rpc, closeAccount } from '../erasure-b2a/cases.mjs';
import { v2 } from './recovery-fixture.mjs';

const env = await localDb();
const db = env.client;
try {
  await db.query(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await db.query(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'",`gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  const f = await v2(db);
  const {a,b,one} = f;
  for (const role of ['service_role','anon','authenticated']) {
    assert.equal((await one(`select count(*)::int n from pg_proc where proname like 'growth_artwork_%'
      and has_function_privilege($1,oid,'execute')`, role)).n,0);
  }
  const workItemId = await f.create('instagram',{instagram:'image_text',youtube:'video'});
  await f.act(workItemId,'instagram','edit',{body:'手写正文'});
  await f.act(workItemId,'youtube','simulate');
  async function scope(platform) {
    const t = await f.get(workItemId,platform);
    return {businessId:b,workItemId,targetId:t.id,accountId:t.account_project_id,bindingId:t.binding_id,
      manifestRevision:await f.man(workItemId),targetRevision:t.revision,selectedId:t.selected_id};
  }
  const ig = await scope('instagram');
  const yt = await scope('youtube');
  const load = (p,op='history',actor=a) => rpc(db,'growth_artwork_read',actor,{...p,op});
  const save = (p,client=db) => rpc(client,'growth_artwork_save',a,p);
  const seed = async usage => {
    const row = await one(`insert into library_documents(actor_id,request_id,kind,purpose,status,original_bytes)
      values($1,$2,'image','authored','ready',100) returning id`,a,id());
    return {id:row.id,version:1,accessRevision:0,claimRevision:0,usage};
  };
  const command = async p => ({...p,action:'save',parentId:null,confirmed:true,requestId:id(),
    direction:'手写方向',images:[await seed('cover')]});
  const first = await command(ig);
  for (const usage of ['illustration','subject','scene','product']) first.images.push(await seed(usage));
  const second = await command(yt);
  assert.deepEqual((await load(ig)).versions,[]);
  await assert.rejects(load(ig,'history',id()),/GROWTH_NOT_FOUND/);
  await assert.rejects(load({...ig,businessId:id()}),/GROWTH_NOT_FOUND|GROWTH_VERSION_CONFLICT/);
  await assert.rejects(save({...first,confirmed:false}),/GROWTH_INPUT_INVALID/);
  await assert.rejects(save({...first,images:[...first.images,{...second.images[0],usage:'illustration',version:9}]}),/GROWTH_VERSION_CONFLICT/);
  assert.equal((await load(ig,'choices')).items.filter(i=>i.claimRevision===0).length,6);
  const saved = await save(first);
  assert.deepEqual(await save(first),saved);
  await assert.rejects(rpc(db,'library_grant_receipt',a,first.requestId),/GROWTH_NOT_FOUND/);
  await assert.rejects(save({...first,requestId:id(),parentId:saved.versionId,accountId:yt.accountId}),/GROWTH_VERSION_CONFLICT/);
  await assert.rejects(save({...first,requestId:id(),parentId:saved.versionId,bindingId:yt.bindingId}),/GROWTH_VERSION_CONFLICT/);
  await assert.rejects(save({...first,direction:'不同'}),/GROWTH_REQUEST_REUSED/);
  const other = await save(second);
  assert.notEqual(other.versionId,saved.versionId);
  const latest = async p => (await load(p)).versions[0];
  assert.deepEqual((await latest(ig)).images.map(i=>i.id),first.images.map(i=>i.id));
  assert.equal((await latest(yt)).images[0].id,second.images[0].id);
  assert.equal((await load({...yt,documentId:first.images[0].id},'choices')).items.length,0);
  assert.deepEqual((await one('select body,assets from growth_platform_versions where id=$1',ig.selectedId)),{body:'手写正文',assets:[]});
  console.log('PASS two targets, three references, private authorization, rollback, replay and no publishing assets');

  const peer = new db.constructor({connectionString:'postgres://postgres@'+env.address+'/perf'});
  await peer.connect();
  await peer.query("select set_config('request.jwt.claim.sub',$1,false)",[a]);
  try {
    const edit = {...first,images:[],direction:'第二版',parentId:saved.versionId};
    const attempts = await Promise.allSettled([save({...edit,requestId:id()}),save({...edit,requestId:id()},peer)]);
    assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1);
    assert.match(attempts.find(r=>r.status==='rejected').reason.message,/GROWTH_VERSION_CONFLICT/);
  } finally { await peer.end(); }
  const before = await latest(ig);
  const restore = {...ig,action:'restore',confirmed:true,sourceId:saved.versionId,requestId:id(),parentId:before.versionId};
  await assert.rejects(save({...restore,sourceId:other.versionId}),/GROWTH_VERSION_CONFLICT|GROWTH_NOT_FOUND/);
  const recovered = await save(restore);
  assert.equal(recovered.version,3);
  assert.equal((await latest(ig)).parentId,before.versionId);
  assert.equal((await latest(ig)).direction,first.direction);
  await f.act(workItemId,'instagram','edit',{title:'新标题'});
  await assert.rejects(load(ig),/GROWTH_VERSION_CONFLICT/);
  const newer = await scope('instagram');
  assert.notEqual((await latest(newer)).selectedId,newer.selectedId);
  const cover = first.images[0].id;
  const change = (mode,revision) => rpc(db,'library_grant_write',a,{kind:'scope',requestId:id(),businessId:b,
    id:cover,version:1,revision,mode,targets:{}});
  await change('private',1);
  assert.equal((await latest(newer)).unavailable,1);
  assert.equal((await latest(newer)).direction,first.direction);
  assert.deepEqual(await load({requestId:first.requestId},'receipt'),saved);
  await change('shared',2);
  assert.equal((await latest(newer)).unavailable,1);
  await assert.rejects(save({...restore,...newer,parentId:recovered.versionId,requestId:id()}),/GROWTH_VERSION_CONFLICT|GROWTH_MEDIA_REQUIRED/);
  console.log('PASS concurrent edits, append-only restore, manuscript drift and revoke/regrant');
  await db.query('set role service_role');
  try { await rpc(db,'library_delete',a,cover); } finally { await db.query('reset role'); }
  assert.equal((await one('select count(*)::int n from growth_artwork_images where document_id=$1',cover)).n,0);
  assert.equal((await latest(newer)).unavailable,1);
  assert.equal((await latest(newer)).direction,first.direction);
  console.log('PASS source deletion clears artwork references without removing handwritten direction');
  assert.equal(await load({requestId:first.requestId},'receipt'),null);
  await closeAccount(db,{actor:a});
  await assert.rejects(load(newer),/GROWTH_NOT_FOUND/);
  for (const action of ['content','turns','runtime']) await rpc(db,'account_erasure_scrub_'+action,a);
  for (const table of ['growth_artwork_versions','growth_artwork_images']) {
    assert.equal((await db.query('select 1 from '+table)).rowCount,0);
  }
  assert.equal(Number(await rpc(db,'account_erasure_body_remaining',a)),0);
  console.log('PASS receipt isolation, account erasure and zero remaining artwork');
} finally { await env.close(); }
