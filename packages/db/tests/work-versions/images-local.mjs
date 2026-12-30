/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import { localDb } from '../runtime-view-perf/local-db.mjs';
import { rpc } from '../erasure-b2a/cases.mjs';

const env = await localDb();
const db = env.client;
const other = new db.constructor({connectionString:'postgres://postgres@'+env.address+'/perf'});
try {
  await other.connect();
  const a = id(), b = id(), stranger = id();
  const input = {op:'begin',businessId:b,requestId:id(),filename:'4k.png',format:'png',contentType:'image/png',
    bytes:32000000,digest:'a'.repeat(64)};
  const one = async (sql,...args) => (await db.query(sql,args)).rows[0];
  const service = async (client,name,...args) => {
    await client.query('set role service_role');
    try { return await rpc(client,name,...args); }
    finally { await client.query('reset role'); }
  };
  const image = (patch={},actor=a,client=db) => service(client,'library_image_upload',actor,{...input,...patch});
  const usage = async () => Number(await rpc(db,'library_usage',a));
  await db.query("insert into profiles(id,membership_level) values($1,'gold'),($2,'gold')",[a,stranger]);
  await db.query("insert into opc_businesses(id,actor_id,name) values($1,$2,'B')",[b,a]);
  await db.query(`insert into membership_plans(name,level,allow_fusion_review,allow_fusion_compare,library_storage_bytes)
    values('Gold','gold',true,true,32000000) on conflict(level) do update set library_storage_bytes=32000000`);
  for (const role of ['anon','authenticated','service_role']) {
    assert.equal((await one("select has_function_privilege($1,'library_image_upload(uuid,jsonb)','execute') ok",role)).ok,false);
  }
  await db.query('grant execute on function library_image_upload(uuid,jsonb) to service_role');
  await db.query("update system_settings set value='false' where key='library_upload_enabled'");
  await assert.rejects(image(),/LIBRARY_DISABLED/);
  await db.query("update system_settings set value='true' where key='library_upload_enabled'");
  await assert.rejects(image({},stranger),/LIBRARY_NOT_FOUND/);
  await assert.rejects(image({bytes:32000001}),/LIBRARY_INVALID/);
  await assert.rejects(service(db,'library_upload_begin',a,id(),'4k.png','png','authored',10000001),/LIBRARY_INVALID/);
  const second = id();
  const race = await Promise.allSettled([image(),image({requestId:second},a,other)]);
  assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
  assert.match(race.find(r=>r.status==='rejected').reason.message,/LIBRARY_SPACE/);
  if (race[1].status==='fulfilled') input.requestId=second;
  const {documentId:did} = await image();
  assert.equal(await usage(),32000000);
  await assert.rejects(image({digest:'b'.repeat(64)}),/LIBRARY_NOT_FOUND/);
  await assert.rejects(service(db,'library_publish',a,did,1,'[]'),/LIBRARY_INVALID/);
  await assert.rejects(service(db,'library_document_read',a,did,false),/LIBRARY_NOT_FOUND/);
  const part = a+'/'+did+'/part-1';
  assert.deepEqual(await service(db,'library_paths_claimed',[part]),[part]);
  const finish = {op:'publish',width:3840,height:2160};
  await assert.rejects(image({...finish,bytes:31999999}),/LIBRARY_NOT_FOUND/);
  await assert.rejects(image({...finish,width:90000}),/LIBRARY_IMAGE_INVALID/);
  await db.query('update opc_businesses set archived_at=now() where id=$1',[b]);
  await assert.rejects(image(finish),/LIBRARY_NOT_FOUND/);
  await db.query('update opc_businesses set archived_at=null where id=$1',[b]);
  assert.equal((await image(finish)).status,'ready');
  assert.equal((await image(finish)).status,'ready');
  assert.equal(await usage(),32000000);
  assert.equal((await service(db,'library_document_read',a,did)).original_bytes,32000000);
  await assert.rejects(service(db,'library_document_read',stranger,did),/LIBRARY_NOT_FOUND/);
  assert.deepEqual(await service(db,'library_paths_claimed',[part]),[]);
  const scope = await one('select business_id,access_mode,revision from library_item_scopes where document_id=$1',did);
  assert.equal(scope.business_id,b);
  assert.equal(scope.access_mode,'private');
  assert.equal(Number(scope.revision),1);
  assert.equal((await service(db,'library_delete',a,did,false,true)).status,'ready');
  await service(db,'library_delete',a,did);
  await assert.rejects(service(db,'library_document_read',a,did),/LIBRARY_NOT_FOUND/);
  const observe = absent => service(db,'library_cleanup_observe',a,did,absent);
  assert.equal(await observe(true),false);
  await db.query("update library_upload_reservations set original_guard_until=now()-interval '1 second' where document_id=$1",[did]);
  assert.equal(await observe(true),false);
  assert.equal(await observe(false),false);
  assert.equal(await observe(true),false);
  await db.query("update library_upload_reservations set absent_observed_at=now()-interval '2 seconds' where document_id=$1",[did]);
  assert.equal(await observe(true),true);
  assert.equal(await usage(),0);
  const pending = await image({requestId:id()});
  await db.query("update library_upload_reservations set original_guard_until=now()-interval '1 second' where document_id=$1",[pending.documentId]);
  await assert.rejects(image({...finish,requestId:(await one('select request_id from library_documents where id=$1',pending.documentId)).request_id}),
    /LIBRARY_UPLOAD_EXPIRED/);
  assert.equal((await service(db,'library_delete',a,pending.documentId,true,true,true)).status,'deleting');
  console.log('PASS private 4K uploads, capacity race, owner read, scope, retries, expiry, late part and cleanup');
} finally { await other.end(); await env.close(); }
