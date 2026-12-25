/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Local-only: re-applies the payment migrations 0308 and 0310 on the final catalog (each together with every later
// migration, tail-replay.mjs) and proves the complete catalog comes out unchanged. 0298 and 0335 are not replayable on the final
// catalog: they patch function text that later migrations rewrote (0578 rewrote pay_waffo_admit_purchase whole, which 0335 anchors on),
// so they must refuse and leave the catalog untouched.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {POSTGRES_IMAGE} from '../v3/images.mjs';
import {buildFromFiles,installPgCronStub} from '../baseline/build-from-files.mjs';
import {droppedByOldPathDrop,replayTail,withoutDroppedPatchTargets,withoutPatchBlock} from '../content-erasure/tail-replay.mjs';
if (process.argv.slice(2).join(' ') !== '--local-only' || process.env.CI) throw new Error('Require --local-only');
const root=resolve(import.meta.dirname,'../../../..');
const read=path=>readFileSync(resolve(root,path),'utf8');
const run=(cmd,args,input)=>spawnSync(cmd,args,{input,encoding:'utf8',cwd:root,
 env:{PATH:process.env.PATH,HOME:process.env.HOME},maxBuffer:64*1024*1024,timeout:600000});
const ok=r=>{if(r.status!==0||r.error)throw new Error((r.stderr||String(r.error)).slice(-5000));return r.stdout.trim();};
const endpoint=ok(run('docker',['context','inspect','--format','{{.Endpoints.docker.Host}}']));
assert.ok(endpoint.startsWith('unix:///')&&!endpoint.includes('\n'),'only local Docker socket');
const docker=(args,input)=>run('docker',['--host',endpoint,...args],input);
ok(docker(['image','inspect',POSTGRES_IMAGE]));
const name=`graylum-pay-replay-${randomUUID().slice(0,8)}`;
const psql=(db,input)=>docker(['exec','-i',name,'psql','-X','-qAt','-U','postgres','-d',db,'-v','ON_ERROR_STOP=1'],input);
const fp=read('packages/db/tests/baseline/fingerprint.sql');
const objectSql=fp.slice(0,fp.indexOf('-- FINAL'))+'SELECT jsonb_object_agg(k,d ORDER BY k) FROM grouped;';
const report={checks:[],skipped:[]};
try {
 ok(docker(['run','-d','--pull=never','--name',name,'-e','POSTGRES_DB=b2a','-e','POSTGRES_HOST_AUTH_METHOD=trust',POSTGRES_IMAGE]));
 let ready=false;
 for(let i=0;i<300&&!ready;i++){
  ready=docker(['exec',name,'pg_isready','-h','127.0.0.1','-U','postgres','-d','b2a']).status===0;
  if(!ready)await new Promise(resolve=>setTimeout(resolve,200));
 }
 assert.ok(ready,'local postgres ready');
 installPgCronStub(root,name,(argv,input)=>ok(docker(['exec',...argv],input)));
 const outcome=r=>({ok:r.status===0&&!r.error,error:r.stderr});
 const built=buildFromFiles(root,{applyFile:path=>outcome(psql('b2a',read(path))),
  applyServerOnly:input=>outcome(docker(['exec',name,'psql','-X','-qAt','-U','postgres','-d','b2a','-c',input]))});
 assert.equal(built.failed,null);
 const finalCatalog=JSON.parse(ok(psql('b2a',objectSql)));
 // One copy of the final database per case, so a failed replay never contaminates the next.
 const copy=tag=>{const db='t_'+tag;
  ok(docker(['exec',name,'psql','-X','-qAt','-U','postgres','-d','postgres','-c',`CREATE DATABASE ${db} TEMPLATE b2a`]));
  const sql=input=>psql(db,input);return {sql,snapshot:()=>JSON.parse(ok(sql(objectSql)))};};
 // 0522 rewrote pay_stripe_mp_record_external_refund whole: every wallet credit pack is recorded for a person to settle, not only one under
 // a dispute. That supersedes the wallet-pack scope patches of 0308 (wallet-pack-convert) and 0310 (scope aligned with the router), whose
 // anchors are gone on the final catalog. Only when the final definition carries 0522's scope are those two blocks left out of the replay.
 const recorder=Object.keys(finalCatalog).filter(k=>k.startsWith('fn:pay_stripe_mp_record_external_refund('));
 assert.equal(recorder.length,1,'one external refund recorder');
 assert.match(finalCatalog[recorder[0]],/0522 \(deep review item 5\): every wallet credit pack/,'0522 scope in the final recorder');
 const supersededBlocks={'0308_pay_dispute_guard.sql':"RAISE EXCEPTION 'PAY_DISPUTE_WALLET_PATCH'",
  '0310_pay_dispute_wallet_refund_serialization.sql':"RAISE EXCEPTION 'PAY_DISPUTE_WALLET_REFUND_SCOPE_PATCH'"};
 const rewritten=Object.fromEntries(Object.entries(supersededBlocks).map(([name,needle])=>[name,withoutPatchBlock(read('packages/db/migrations/'+name),needle)]));
 report.skipped.push('0308, 0310: wallet-pack scope patch of pay_stripe_mp_record_external_refund left out (superseded by 0522)');
 for(const file of ['0308_pay_dispute_guard','0310_pay_dispute_wallet_refund_serialization']){
  const migrationPath=`packages/db/migrations/${file}.sql`;
  const {sql,snapshot}=copy(file.slice(0,4));
  // 0308 also patches two functions of the old BILL2 path (bill2_payg_claim, bill2_payg_compensate) that 0505 dropped; those rows are left out
  // of its patch lists and every other patch still runs. Each removed target is recorded.
  const {sql:first,removed}=withoutDroppedPatchTargets(rewritten[file+'.sql']??read(migrationPath),droppedByOldPathDrop(read));
  if(removed.length)report.skipped.push(file.slice(0,4)+': patch rows for functions dropped by 0505 left out of the re-applied migration: '+removed.join(', '));
  await replayTail({root,read,sql,ok,snapshot,finalCatalog,report,migrationPath,first,rewritten});
  report.checks.push(`${file.slice(0,4)} reapplication with all later migrations preserves full catalog`);
 }
 for(const [file,refusal] of [['0298_pay_wallet_membership_refund',/PAY_WALLET_REFUND_PATCH_MISSING/],
  ['0335_pay_failover',/PAY_FAILOVER_PATCH_MISMATCH pay_waffo_admit_purchase\(/]]){
  const tag=file.slice(0,4),{sql,snapshot}=copy(tag);
  const refused=sql(read(`packages/db/migrations/${file}.sql`));
  assert.notEqual(refused.status,0,tag+' refuses on the final catalog');
  assert.match(refused.stderr,refusal);
  assert.deepEqual(snapshot(),finalCatalog,`refused ${tag} leaves the catalog unchanged`);
  report.checks.push(tag+' refuses on the final catalog (anchors rewritten by later migrations) and changes nothing');
 }
 console.log(JSON.stringify(report,null,1));
} finally {
 docker(['rm','-f','-v',name]);
}
