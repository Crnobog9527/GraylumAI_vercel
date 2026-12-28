/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {randomUUID} from 'node:crypto';
import {rpc} from '../erasure-b2a/cases.mjs';
import {brand} from '../platform-position/delivery.mjs';
export async function setup(db,{slotPlatforms=['tiktok','instagram'],title='题'.repeat(187),direction='方向-只讲价格误区',withTry=true,modes=['tt','ig'],xacct=false}={}){
  const f=await brand(db);const {actor:a,business:businessId,ig,yt,add}=f;
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[a]);
  const tt=await add('tiktok');const x=xacct?await add('x'):null;
  const one=async (sql,...args)=>(await db.query(sql,args)).rows[0];
  const write=(name,p,c=db)=>rpc(c,'growth_'+name,a,{businessId,requestId:randomUUID(),...p});
  const view=change=>rpc(db,'growth_position_preview',a,{businessId,change});
  const confirm=async change=>write('position_confirm',{change,previewHash:(await view(change)).previewHash});
  await db.query("update profiles set membership_level='gold' where id=$1",[a]);
  await confirm({action:'enable'});
  const {step,field,schema}=(await view({action:'read'})).fields[0];
  if(modes.includes('tt'))await confirm({action:'bind',mode:'independent',accountId:tt,reviewed:true,overrides:{fields:[{step,field,schema,value:'TT-PRIVATE'}]}});
  if(modes.includes('ig'))await confirm({action:'bind',mode:'adapt',accountId:ig,reviewed:true,overrides:{fields:[{step,field,schema,value:'IG-PRIVATE'}]}});
  const inv=await view({action:'read'});
  const goals=inv.accounts.filter(g=>g.bindingId).map(g=>({platform:g.platform,positioningVersionId:inv.brandId,weeks:[1,2,3,4],source:'user',expectedVersion:0,bindingId:g.bindingId}));
  const day=(await one('select current_date::text d')).d;
  const {stageId}=await write('accept_goals',{stage:{number:1,startsOn:day,timeZone:'UTC',expectedRevision:0},goals});
  let rev=0;
  const addSlot=async(o={})=>{const slotId=randomUUID();await write('save_slots',{stageId,expectedPlanRevision:rev++,changes:[{op:'add',slotId,slot:{plannedOn:day,platforms:slotPlatforms,title,direction,...o}}]});return slotId;};
  const slotId=await addSlot();
  let tr=null;
  if(withTry){tr=randomUUID();await db.query(`insert into growth_tries(id,actor_id,business_id,platform,variable,change,metric,basis,state,target_slot_id) values($1,$2,$3,$4,'opening','change','views','{}','accepted',$5)`,[tr,a,businessId,slotPlatforms[1]??slotPlatforms[0],slotId]);}
  const input={businessId,slotId,title:'短标题',primary:'tiktok',forms:{tiktok:'video',instagram:'image_text'}};
  const prepare=async p=>({...p,requestId:randomUUID(),previewHash:(await rpc(db,'growth_work_preview',a,p)).previewHash});
  const open=(p,c=db)=>rpc(c,'growth_work_create',a,p);
  const sessions=async work=>(await db.query(`select s.id,s.scope,s.content_deleted_at,s.erased_at,m.content from runtime_sessions s left join runtime_scope_material m on m.session_id=s.id where actor_id=$1 and scope->>'workItemId'=$2 order by scope->>'platform' nulls first`,[a,work])).rows;
  return {...f,a,businessId,tt,ig,yt,x,one,write,view,confirm,inv,stageId,day,slotId,addSlot,tr,input,prepare,open,sessions,step,field,schema};
}
// second-segment helpers
export async function v2(db,opt={}){
  const f=await setup(db,{xacct:true,...opt});const a=f.a,b=f.businessId;const one=f.one;
  await db.query(`insert into system_settings(key,value) values ('core_path_v2',$1) on conflict (key) do update set value=excluded.value`,[JSON.stringify({enabled:true,stopLoss:{limitUsd:1000,p:8,poolSize:8,uFastUsd:1,uBigUsd:5}})]);
  const inv=()=>f.view({action:'read'});
  const create=async(primary,forms,title='直建')=>(await f.open(await f.prepare({businessId:b,title,primary,forms}))).workItemId;
  const get=(w,p)=>one('select * from growth_work_targets where work_item_id=$1 and platform=$2',w,p);
  const man=async w=>(await one('select revision from growth_work_origins where work_item_id=$1',w)).revision;
  const cmd=async(w,p,action,fields={},x={})=>{const t=await get(w,p);return {businessId:b,workItemId:w,manifestRevision:await man(w),targetRevision:t.revision,selectedId:t.selected_id,targetId:t.id,requestId:randomUUID(),action,fields,...x};};
  const save=(p,c=db)=>f.write('platform_save',p,c);
  const act=async(w,p,action,fields,x)=>save(await cmd(w,p,action,fields,x));
  const conf=async(w,p,x={})=>{const t=await get(w,p);return {businessId:b,workItemId:w,manifestRevision:await man(w),targetId:t.id,targetRevision:t.revision,requestId:randomUUID(),selectedId:t.selected_id,batch:t.batch,kind:'submit',...x};};
  const fire=(p,c=db)=>f.write('confirm_target',p,c);
  const pub=async id=>one('select * from growth_publications where id=$1',id);
  const resolve=async(w,id,event,x={},c=db)=>f.write('resolve_target',{publicationId:id,revision:(await pub(id)).revision,event,workItemId:w,...x},c);
  const receipt=id=>rpc(db,'growth_target_receipt',a,b,id);
  const change=async(w,p,active,form,x={})=>{const t=await get(w,p);const bind=(await inv()).accounts.find(z=>z.platform===p).bindingId;return f.write('target_change',{workItemId:w,platform:p,form,manifestRevision:await man(w),targetRevision:t?.revision??0,bindingId:bind,goalId:null,active,...x});};
  const media=async(w,p,n=1)=>{const t=await get(w,p);const video=t.form==='video';const {id}=await one(`insert into library_documents(actor_id,request_id,kind,purpose,status,original_bytes) values($1,$2,$3,'authored','ready',100) returning id`,a,randomUUID(),video?'video':'image');
    await db.query(`insert into library_item_scopes(actor_id,business_id,source_id,source_kind,document_id,source_version,source_purpose,access_mode,targets) values($1,$2,$3,'document',$3,1,'authored','targets',$4)`,[a,b,id,{[t.account_project_id]:p}]);
    return {id,order:n,version:1,accessRevision:1,usage:video?'finished_video':'slide',source:'library',accountId:t.account_project_id,platform:p};};
  const sharePreview=(w,targetId)=>rpc(db,'growth_share_preview',a,{businessId:b,workItemId:w,targetId});
  const share=async(w,targetId,fields)=>f.write('share_save',{workItemId:w,targetId,fields,manifestRevision:await man(w),previewHash:(await sharePreview(w,targetId)).previewHash});
  const sync=async(w,targets)=>{const p=await sharePreview(w,null);const list=[];for(const [plat,fields,keep] of targets){const t=await get(w,plat);list.push({targetId:t.id,targetRevision:t.revision,selectedId:t.selected_id,fields,keep});}
    return f.write('sync_versions',{workItemId:w,manifestRevision:await man(w),bodyId:p.bodyId,copyId:p.copyId,targets:list});};
  const sess=async(w,plat)=>(await one("select id from runtime_sessions where actor_id=$1 and scope->>'workItemId'=$2 and coalesce(scope->>'platform','shared')=$3",a,w,plat))?.id;
  const delChat=async sid=>{const pv=await rpc(db,'opc_chat_delete',a,sid,'preview',null);return {pv,r:await rpc(db,'opc_chat_delete',a,sid,pv.messages||pv.results?'discard':'empty',pv.messages||pv.results?pv.revision:null)};};
  return {...f,b,inv,create,get,man,cmd,save,act,conf,fire,pub,resolve,receipt,change,media,sharePreview,share,sync,sess,delChat};
}
