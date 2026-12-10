/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// ADMIN-OVERHAUL (Owner 2026-12-03 "做，没人用过就能删"): admin_delete_unused_modules, the one function behind deleting a module from
// the back office. Checked: a module nobody used is deleted together with its publication registrations, and a Skill left
// without a module is archived (a shared one is not); every kind of use refuses the whole batch and changes nothing; two
// deletions of the same module at once both answer and delete it once; a use that starts while a deletion runs, and a
// deletion that starts while a use is being written, never end with a used module deleted; only an active administrator
// may call it, only service_role may execute it.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {localDb,root} from '../runtime-view-perf/local-db.mjs';
const db=await localDb(),c=db.client,report={build:db.build,checks:[]};
const {Client}=createRequire(resolve(root,'package.json'))('pg');
const second=new Client({connectionString:`postgres://postgres@${db.address}/perf`});
await second.connect();
const one=async(sql,args=[],client=c)=>(await client.query(sql,args)).rows[0]?.v;
const refusal=async promise=>{try{await promise;}catch(error){return error;}assert.fail('accepted');};
const sleep=ms=>new Promise(done=>setTimeout(done,ms));

// Fixture rows are written past triggers and foreign keys (session_replication_role=replica), as the function under test only
// reads them or deletes them. Columns the test does not care about get a value of their type, found in the catalog.
const filler={uuid:()=>randomUUID(),text:()=>'x','character varying':()=>'x',jsonb:()=>'{}',json:()=>'{}',integer:()=>0,bigint:()=>0,
 numeric:()=>0,boolean:()=>false,'timestamp with time zone':()=>new Date().toISOString(),date:()=>'2026-01-01',ARRAY:()=>'{}'};
async function insert(table,values,client=c){
 const columns=(await c.query(`select column_name,data_type from information_schema.columns where table_schema='public' and table_name=$1
  and is_nullable='NO' and column_default is null and is_generated='NEVER' and identity_generation is null`,[table])).rows;
 const row={...Object.fromEntries(columns.map(col=>{assert.ok(filler[col.data_type],table+'.'+col.column_name+' '+col.data_type);return [col.column_name,filler[col.data_type]()];})),...values};
 const names=Object.keys(row);
 await client.query('set session_replication_role=replica');
 try{await client.query(`insert into ${table}(${names.join(',')}) values(${names.map((_,i)=>'$'+(i+1)).join(',')})`,names.map(name=>row[name]));}
 finally{await client.query('set session_replication_role=origin');}
 return row;
}
const call=(actor,ids,client=c)=>one('select admin_delete_unused_modules($1,$2) v',[actor,ids],client);
const exists=(table,column,value)=>one(`select count(*)::int v from ${table} where ${column}=$1`,[value]);

try{
 const admin=randomUUID(),ordinary=randomUUID(),disabled=randomUUID();
 await insert('profiles',{id:admin,role:'admin',status:'active',is_deleted:'false'});
 await insert('profiles',{id:ordinary,role:'user',status:'active',is_deleted:'false'});
 await insert('profiles',{id:disabled,role:'admin',status:'disabled',is_deleted:'false'});
 const revisions=new Map(); // each Skill's real package revision: a registration written without the fixture bypass must point at one
 const skill=async(status='published')=>{
  const id=randomUUID();
  const hash='a'.repeat(64),revision=randomUUID();
  await insert('skills',{id,skill_key:'module-'+id,status,content_kind:'directory',published_version:1,published_content:'x',
   published_content_hash:hash,published_at:new Date().toISOString(),published_by:admin,audit_metadata:'{}'});
  // The complete package revision a published directory Skill has; archiving re-checks it (enforce_skill_package_kind).
  await insert('skill_revisions',{id:revision,skill_id:id,version:1,content:'x',content_hash:hash});
  await insert('skill_packages',{revision_id:revision,skill_id:id,entry_hash:hash,package_hash:hash});
  revisions.set(id,revision);
  return id;
 };
 // A module as the back office creates it: a Skill and `publications` registrations, the last one enabled.
 const published=async({skillId,publications=3,title='建错的模块',link=null}={})=>{
  const id=randomUUID(),ownSkill=skillId===undefined?await skill():skillId;
  await insert('modules',{id,title,active:false,skill_id:ownSkill,link_module_id:link});
  for(let i=0;i<publications;i++) await insert('artifact_workflows',{id:'admin-'+randomUUID(),module_id:id,skill_id:ownSkill,
   revision_id:revisions.get(ownSkill)??randomUUID(),workflow:'{}',label:title,enabled:i===publications-1});
  return {id,skill:ownSkill,workflow:await one("select id v from artifact_workflows where module_id=$1 and enabled",[id])};
 };
 const state=async m=>({module:await exists('modules','id',m.id),registrations:await exists('artifact_workflows','module_id',m.id),
  skill:m.skill?await one('select status v from skills where id=$1',[m.skill]):null});

 // 1. Nobody used it: the module and its registrations go, its Skill is archived (not deleted).
 const unused=await published();
 assert.deepEqual(await state(unused),{module:1,registrations:3,skill:'published'});
 assert.deepEqual(await call(admin,[unused.id]),{deleted:[unused.id],blocked:[],archivedSkills:[unused.skill]});
 assert.deepEqual(await state(unused),{module:0,registrations:0,skill:'archived'});
 assert.deepEqual(await one('select jsonb_build_object(\'by\',archived_by,\'at\',archived_at is not null,\'packages\',published_version) v from skills where id=$1',[unused.skill]),
  {by:admin,at:true,packages:1});
 // A module that never published anything is deleted as before.
 const plain=randomUUID();await insert('modules',{id:plain,title:'空模块',active:false,skill_id:null,link_module_id:null});
 assert.deepEqual(await call(admin,[plain]),{deleted:[plain],blocked:[],archivedSkills:[]});
 // Already gone, or never there: nothing to delete and nothing refused.
 assert.deepEqual(await call(admin,[unused.id,randomUUID()]),{deleted:[],blocked:[],archivedSkills:[]});
 report.checks.push('an unused module is deleted with its registrations; its Skill is archived, not deleted; a missing module is not an error');

 // 2. A Skill another module still uses stays published; a batch of a module and its own card goes together.
 const shared=await skill(),first=await published({skillId:shared}),other=await published({skillId:shared});
 assert.deepEqual(await call(admin,[first.id]),{deleted:[first.id],blocked:[],archivedSkills:[]});
 assert.equal((await state(other)).skill,'published');
 const base=await published(),card=await published({skillId:null,publications:0,title:'功能卡片',link:base.id});
 assert.deepEqual((await call(admin,[base.id])).blocked,[{id:base.id,reason:'cards'}]);
 const both=await call(admin,[card.id,base.id]);
 assert.deepEqual([...both.deleted].sort(),[base.id,card.id].sort());
 report.checks.push('a shared Skill stays published; a card blocks its module unless both are deleted together');

 // 3. Every kind of use refuses the whole batch and changes nothing.
 const actor=randomUUID();await insert('profiles',{id:actor,role:'user',status:'active',is_deleted:'false'});
 // Rows as each table's own checks require them; everything else is filled in by type.
 const earlier=m=>one('select id v from artifact_workflows where module_id=$1 and not enabled limit 1',[m.id]);
 const sections=JSON.stringify(['a']),label=()=>'t'+randomUUID().slice(0,8);
 const uses={
  conversations:m=>insert('conversations',{module_id:m.id,title:'t'}),
  'conversations (mentor turn)':m=>insert('turns',{actor_id:actor,kind:'mentor',policy:JSON.stringify({mentor:{moduleId:m.id,stepId:'step-1'}})}),
  // Dated before the modules, so only the Skill it names counts here (a chat opened after them refuses both: checked below).
  'conversations (pinned Skill turn)':m=>insert('turns',{actor_id:actor,kind:'chat',opened_at:'2000-01-01T00:00:00Z',
   policy:JSON.stringify({workSkill:{moduleId:m.id}})}),
  'conversations (report turn)':m=>insert('turns',{actor_id:actor,kind:'report',policy:JSON.stringify({report:{moduleId:m.id}})}),
  projects:m=>insert('artifact_projects',{module_id:m.id,account:'acc',work_kind:'result'}),
  accounts:m=>insert('artifact_accounts',{module_id:m.id,account:'acc'}),
  drafts:m=>insert('opc_drafts',{registration:m.workflow,mode:'mentor'}),
  'drafts (slice pair)':async m=>insert('agent_slice_pairs',{id:label(),script_workflow:m.workflow,title_workflow:await earlier(m),max_chars:100,
   script_sections:sections,title_sections:sections}),
  'drafts (reference)':async m=>insert('artifact_reference_configs',{id:label(),source_workflow:await earlier(m),target_workflow:m.workflow,max_chars:100,
   section_ids:sections}),
  other:m=>insert('artifact_workflows',{id:'seeded-'+randomUUID(),module_id:m.id,skill_id:m.skill,revision_id:randomUUID(),workflow:'{}',label:'x',enabled:false}),
 };
 for(const [name,use] of Object.entries(uses)){
  const used=await published(),bystander=await published();
  await use(used);
  const before=[await state(used),await state(bystander)];
  const answer=await call(admin,[bystander.id,used.id]);
  assert.deepEqual(answer,{deleted:[],blocked:[{id:used.id,reason:name.split(' ')[0]}],archivedSkills:[]},name);
  assert.deepEqual([await state(used),await state(bystander)],before,name+': nothing changed, the unused one of the batch included');
 }
 // A turn that names another module does not count against this one.
 const quiet=await published();
 await insert('turns',{actor_id:actor,kind:'mentor',policy:JSON.stringify({mentor:{moduleId:randomUUID()},note:quiet.id})});
 assert.deepEqual((await call(admin,[quiet.id])).deleted,[quiet.id]);
 // An ordinary chat records no module (load_skill writes no row; a picked Skill is kept only while the turn waits for credits),
 // so any chat turn opened since a module with a Skill was created refuses it. A chat from before the module, a turn of
 // another kind, and a module that never had a Skill do not.
 const chatted=await published(),beside=await published(),bare=randomUUID();
 await insert('modules',{id:bare,title:'空模块',active:false,skill_id:null,link_module_id:null});
 await insert('turns',{actor_id:actor,kind:'voice',policy:'{}'});
 assert.deepEqual((await call(admin,[beside.id])).deleted,[beside.id],'a turn that is not a chat');
 await insert('turns',{actor_id:actor,kind:'chat',policy:'{}'});
 const chatBefore=await state(chatted);
 assert.deepEqual(await call(admin,[bare,chatted.id]),{deleted:[],blocked:[{id:chatted.id,reason:'chat'}],archivedSkills:[]});
 assert.deepEqual(await state(chatted),chatBefore,'used only in an ordinary chat: nothing changed');
 assert.deepEqual((await call(admin,[bare])).deleted,[bare],'a module that never had a Skill cannot have been loaded');
 const afterChat=await published();
 assert.deepEqual((await call(admin,[afterChat.id])).deleted,[afterChat.id],'a chat from before the module was created');
 report.checks.push('conversation, turn (mentor, pinned Skill, report), project, account, draft, slice pair, reference and seeded registration each refuse the whole batch; nothing changes');
 report.checks.push('a module with a Skill is refused once any ordinary chat turn was opened after it was created; an earlier chat, another kind of turn and a module without a Skill are not');

 // 4. Two deletions of the same module at once: both answer, the module is deleted once.
 const raced=await published();
 const answers=await Promise.all([call(admin,[raced.id]),call(admin,[raced.id],second)]);
 assert.deepEqual(answers.map(a=>a.deleted.length).sort(),[0,1]);
 assert.ok(answers.every(a=>a.blocked.length===0));
 assert.deepEqual(await state(raced),{module:0,registrations:0,skill:'archived'});
 report.checks.push('two deletions at once: one deletes, the other finds nothing; no error, no leftover');

 // 5. A use being written while the deletion starts: the deletion waits for it and then refuses.
 const contested=await published();
 await second.query('begin');
 await second.query('insert into artifact_workflows(id,module_id,skill_id,revision_id,workflow,label,enabled) select $1,module_id,skill_id,revision_id,workflow,label,false from artifact_workflows where id=$2',
  ['seeded-'+randomUUID(),contested.workflow]); // a real insert: its foreign key takes the key lock on the module
 const waiting=call(admin,[contested.id]);
 await sleep(400);
 assert.equal(await one("select count(*)::int v from pg_stat_activity where wait_event_type='Lock' and query like '%admin_delete_unused_modules%'",[],second),1,'the deletion waits');
 await second.query('commit');
 assert.deepEqual((await waiting).blocked,[{id:contested.id,reason:'other'}]);
 assert.equal((await state(contested)).module,1);
 // The other way round: a use that starts while a deletion is open waits, then fails its foreign key; the module is gone.
 const leaving=await published();
 await c.query('begin');
 assert.deepEqual((await call(admin,[leaving.id])).deleted,[leaving.id]);
 const late=refusal(second.query('insert into artifact_workflows(id,module_id,skill_id,revision_id,workflow,label,enabled) values($1,$2,$3,$4,$5,$6,false)',
  ['seeded-'+randomUUID(),leaving.id,leaving.skill,revisions.get(leaving.skill),'{}','x']));
 await sleep(400);
 await c.query('commit');
 assert.equal((await late).code,'23503');
 assert.equal((await state(leaving)).module,0);
 // A deletion that cannot get the lock gives up after its lock timeout instead of queueing forever.
 const held=await published();
 await second.query('begin');await second.query('select 1 from modules where id=$1 for update',[held.id]);
 assert.equal((await refusal(call(admin,[held.id]))).code,'55P03');
 await second.query('rollback');
 assert.equal((await state(held)).module,1);
 report.checks.push('a concurrent use makes the deletion wait and refuse; a use behind an open deletion fails its foreign key; a held lock times out');

 // 6. Who may call it.
 const guarded=await published();
 for(const who of [ordinary,disabled,randomUUID()]) assert.equal((await refusal(call(who,[guarded.id]))).code,'42501');
 for(const ids of [[],null,Array.from({length:101},()=>randomUUID())]) assert.equal((await refusal(call(admin,ids))).code,'22023');
 assert.equal((await state(guarded)).module,1);
 for(const [role,expected] of [['anon',false],['authenticated',false],['service_role',true]])
  assert.equal(await one("select has_function_privilege($1,'public.admin_delete_unused_modules(uuid,uuid[])','EXECUTE') v",[role]),expected,role);
 // The registrations table itself stays closed to the API roles: the function is the only way in.
 for(const role of ['anon','authenticated','service_role'])
  assert.equal(await one("select has_table_privilege($1,'public.artifact_workflows','DELETE') v",[role]),false,role);
 report.checks.push('only an active administrator; 1 to 100 modules; only service_role may execute; artifact_workflows stays closed to API roles');
}catch(error){report.failed=String(error.stack??error);process.exitCode=1;}
finally{await second.end().catch(()=>{});await db.close();report.cleanup='PASS';console.log(JSON.stringify(report,null,2));}
