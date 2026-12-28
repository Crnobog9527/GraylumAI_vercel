/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {describe,it,expect,vi} from 'vitest';
import {contentConfirmation,previewContentErasure,confirmContentErasure} from './content';
const id='00000000-0000-4000-8000-000000000001';
const actor='00000000-0000-4000-8000-000000000002';
const hash='a'.repeat(64);
describe('content erasure API boundary',()=>{
 it('binds the authenticated actor and exact preview identity',async()=>{
  const result={kind:'answer',id,alreadyDeleted:false,affectedExecutions:1,affectedSources:[],preservedSavedVersions:0,previewHash:hash};
  const database={rpc:vi.fn().mockResolvedValue({data:result,error:null})};
  expect(await previewContentErasure(database,actor,{kind:'answer',id})).toEqual(result);
  expect(database.rpc).toHaveBeenCalledWith('content_erasure_preview',{a:actor,k:'answer',target:id});
  database.rpc.mockResolvedValue({data:{...result,id:actor},error:null});
  await expect(previewContentErasure(database,actor,{kind:'answer',id})).rejects.toMatchObject({code:'SERVICE_UNAVAILABLE'});
 });
 it('accepts only the disclosed version and trial metadata',async()=>{
  const version={kind:'platform_version',id,workItemId:actor,platform:'youtube',version:3,published:true};
  const shared={kind:'shared_version',id,workItemId:actor,part:'copy',version:1};
  const kept={kind:'retained_rewrite',id,workItemId:actor,platform:'youtube',version:4};
  const trial={kind:'trial',id,workItemId:actor,platform:'instagram',revision:1};
  const result={kind:'artifact',id,alreadyDeleted:false,affectedExecutions:0,affectedSources:[version,trial,shared,kept,
    {...kept,kind:'retained_basis',workTitle:'拍摄准备',version:5},{...kept,kind:'retained_revision',version:6}],
   preservedSavedVersions:0,previewHash:hash};
  const database={rpc:vi.fn().mockResolvedValue({data:result,error:null})};
  const preview=()=>previewContentErasure(database,actor,{kind:'artifact',id});
  expect(await preview()).toEqual(result);
  for(const bad of [{...shared,part:"unknown"},{...kept,body:"private"},{...version,body:'private'},{...version,published:null},{...trial,revision:0},{...trial,platform:'unknown'}]){
   database.rpc.mockResolvedValue({data:{...result,affectedSources:[bad]},error:null});
   await expect(preview()).rejects.toMatchObject({code:'SERVICE_UNAVAILABLE'});
  }
 });
 it('requires explicit impact acknowledgement and does not accept caller ownership',()=>{
  const input={kind:'session',id,previewHash:hash,acknowledged:true};
  expect(contentConfirmation.safeParse(input).success).toBe(true);
  for(const bad of [{...input,acknowledged:false},{...input,actorId:actor},{...input,previewHash:'old'}])
   expect(contentConfirmation.safeParse(bad).success).toBe(false);
 });
 it.each([
  ['CONTENT_NOT_FOUND','NOT_FOUND'],['CONTENT_ERASED','PRECONDITION_FAILED'],
  ['CONTENT_ERASURE_PREVIEW_CHANGED','CONFLICT'],['CONTENT_ERASURE_BUSY','CONFLICT'],
 ])('maps %s without exposing database details',async(message,code)=>{
  const db={rpc:vi.fn().mockResolvedValue({data:null,error:{message}})};
  await expect(confirmContentErasure(db,actor,{kind:'answer',id,previewHash:hash,acknowledged:true}))
   .rejects.toMatchObject({code,message});
 });
});


it('guided Skill chat reads expose the explicit deletion refusal',async()=>{
 const {skillChatService}=await import('../artifacts/chat');
 const user={auth:{getUser:async()=>({data:{user:{id:actor,email_confirmed_at:'2026-01-01'}},error:null})}};
 const database={rpc:()=>({abortSignal:async()=>({data:null,error:{code:'42501',message:'CONTENT_ERASED'}})})};
 await expect(skillChatService(user as never,database as never).stats())
  .rejects.toMatchObject({code:'PRECONDITION_FAILED',message:'CONTENT_ERASED'});
});

it('research replay exposes the explicit deletion refusal',async()=>{
 const {databaseResearchStore}=await import('../research/store');
 const database={rpc:async()=>({data:null,error:{code:'42501',message:'CONTENT_ERASED'}})};
 await expect(databaseResearchStore(database as never,actor).get(actor,actor))
  .rejects.toMatchObject({code:'PRECONDITION_FAILED',message:'CONTENT_ERASED'});
});
