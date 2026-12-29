/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import { localDb, read } from '../runtime-view-perf/local-db.mjs';
import { rpc } from '../erasure-b2a/cases.mjs';
import { v2 } from '../work-versions/recovery-fixture.mjs';

const env = await localDb();
const db = env.client;
try {
  await db.query(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await db.query(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'",`gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  await db.query(read('packages/db/tests/voice/fixture.sql'));
  const {a,b,one} = await v2(db);
  const cmds = ['voice_selection_workspace','voice_selection_apply'];
  for(const name of cmds) {
    for(const role of ['anon','authenticated','service_role']) {
      assert.equal((await one(`select has_function_privilege($1,$2,'execute') ok`,role,name+'(uuid,jsonb)')).ok,false);
    }
    await db.query('grant execute on function '+name+'(uuid,jsonb) to service_role');
  }
  async function service(index,p={}) {
    await db.query('set role service_role');
    try { return await rpc(db,cmds[index],a,p); } finally { await db.query('reset role'); }
  }
  const state = () => service(0);
  const apply = p => service(1,{requestId:id(),...p});
  const doc = (name,p='authored') => one('select voice_test.doc($1,$2,$3) did',a,name,p).then(r=>r.did);
  const chosen = await doc('CHOSEN'), skipped = await doc('OTHER'), personal = await doc('PRIVATE');
  await doc('REFERENCE','reference');
  const assign = async did => {
    if ((await one("select to_regprocedure('library_grant_write(uuid,jsonb)') is not null ok")).ok) {
      return rpc(db,'library_grant_write',a,{kind:'scope',businessId:b,requestId:id(),id:did,version:1,revision:0,mode:'shared',targets:{}});
    }
    await db.query(`insert into library_item_scopes(actor_id,source_kind,source_id,document_id,business_id,source_version,source_purpose,access_mode)
      values($1,'document',$2,$2,$3,1,'authored','shared')`,[a,did,b]);
  };
  await assign(chosen);
  await assign(skipped);
  const start = {kind:'start',requestId:id()};
  await apply(start);
  await apply(start);
  const initial = await state();
  assert.equal(initial.brands.some(r=>r.id===b),true);
  assert.deepEqual(initial.documents.map(d=>d.id).sort(),[chosen,skipped].sort());
  const selection = did => ({businessId:b,chosen:[{documentId:did,contentVersion:1,accessRevision:'1'}]});
  await assert.rejects(service(0,selection(personal)), /VOICE_STALE/);
  await assert.rejects(service(0,{...selection(chosen),businessId:id()}), /VOICE_STALE/);
  const preview = await service(0,selection(chosen));
  assert.equal(preview.material.length,1);
  assert.equal(preview.material[0].text,undefined);
  async function learn(did) {
    const before = await state();
    const action = {kind:'generate',requestId:id(),revision:before.revision,...selection(did)};
    assert.equal(await service(0,action),null);
    await apply(action);
    assert.deepEqual(await service(0,action),{saved:true});
    await apply(action);
    await assert.rejects(apply({...action,businessId:id()}),/VOICE_REQUEST_CONFLICT/);
    const middle = await state();
    assert.deepEqual(middle.confirmed,before.confirmed);
    const draft = middle.latest;
    assert.equal(draft.status,'draft');
    assert.deepEqual(draft.sources.map(x=>x.documentId),[did]);
    assert.equal(JSON.stringify(draft.profile).includes(did===chosen?'OTHER':'CHOSEN'),false);
    const confirm = {kind:'adopt',id:draft.id,profile:draft.profile,revision:middle.revision,requestId:id()};
    await apply(confirm);
    await apply(confirm);
    assert.equal((await state()).confirmed.id,draft.id);
    return draft;
  }
  await learn(skipped);
  const version = await learn(chosen);
  const prior = await state();
  assert.equal(prior.history.length,1);
  await apply({kind:'enable',revision:prior.revision,enabled:false});
  await assert.rejects(apply({kind:'enable',revision:prior.revision,enabled:true}),/VOICE_REVISION_CONFLICT/);
  await db.query("update library_item_scopes set access_mode='private',revision=revision+1,access_revision=access_revision+1 where document_id=$1",[chosen]);
  const revoked = await state();
  assert.equal(revoked.confirmed,null);
  assert.equal(revoked.revoked.some(v=>v.id===version.id),true);
  await assert.rejects(service(0,selection(chosen)), /VOICE_STALE/);
  await apply({kind:'delete',id:version.id,revision:revoked.revision});
  assert.equal((await state()).revoked.length,0);
  console.log('PASS personal scope, preview, exact material, atomic learning, receipts, confirmation, withdrawal without fallback, deletion');
} finally { await env.close(); }
