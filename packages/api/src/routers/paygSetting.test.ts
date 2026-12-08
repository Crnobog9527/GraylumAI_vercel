/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {expect,it,vi} from 'vitest';
import {settingsRouter} from './settings';
it.each([false,true])('PAYG settings validate single/bulk writes and accept emergency off (bulk=%s)',async bulk=>{
 const profile={id:'test-admin',role:'admin',status:'active',nickname:'Test'};
 const upsert=vi.fn();
 const client={from:()=>({select(){return this;},eq(){return this;},single:async()=>({data:profile,error:null}),upsert})};
 const caller=settingsRouter.createCaller({headers:new Headers(),user:{id:profile.id,app_metadata:{provider:'email'},
  user_metadata:{email_verified:true}},isEmailVerified:true,authProvider:'email',hasSupabaseAdminPrivileges:true,
  supabase:client,supabasePublic:{},supabaseAdmin:{from:()=>({select(){return this;},eq(){return this;},
   single:async()=>({data:null,error:{code:'42501'}})})}} as unknown as Parameters<typeof settingsRouter.createCaller>[0]);
 const write=(value:unknown)=>bulk?caller.updateSystemSettingsBulk([{key:'runtime_payg_staging',value}]):
  caller.updateSystemSettings({key:'runtime_payg_staging',value});
 for(const value of ['{"enabled":false}','false',{enabled:'false'},{enabled:true},null])
  await expect(write(value)).rejects.toMatchObject({code:'BAD_REQUEST'});
 // Valid off gets past schema to the independent writer-permission check.
 await expect(write({enabled:false})).rejects.toMatchObject({code:'SERVICE_UNAVAILABLE'});
 expect(upsert).not.toHaveBeenCalled();
});
it('RUNTIME-PROD: production PAYG writes are validated and the production database marker is never written here',async()=>{
 const profile={id:'test-admin',role:'admin',status:'active',nickname:'Test'};
 const upsert=vi.fn();
 const client={from:()=>({select(){return this;},eq(){return this;},single:async()=>({data:profile,error:null}),upsert})};
 const caller=settingsRouter.createCaller({headers:new Headers(),user:{id:profile.id,app_metadata:{provider:'email'},
  user_metadata:{email_verified:true}},isEmailVerified:true,authProvider:'email',hasSupabaseAdminPrivileges:true,
  supabase:client,supabasePublic:{},supabaseAdmin:{from:()=>({select(){return this;},eq(){return this;},
   single:async()=>({data:null,error:{code:'42501'}})})}} as unknown as Parameters<typeof settingsRouter.createCaller>[0]);
 for(const value of ['{"enabled":false}',{enabled:true},{version:1,enabled:true,windowId:'10000000-0000-4000-8000-000000000001',profiles:[]},null])
  await expect(caller.updateSystemSettings({key:'runtime_payg_production',value})).rejects.toMatchObject({code:'BAD_REQUEST'});
 await expect(caller.updateSystemSettings({key:'runtime_payg_production',value:{enabled:false}})).rejects.toMatchObject({code:'SERVICE_UNAVAILABLE'});
 for(const value of ['production','staging'])
  await expect(caller.updateSystemSettings({key:'runtime_environment',value})).rejects.toMatchObject({code:'BAD_REQUEST'});
 expect(upsert).not.toHaveBeenCalled();
});
it('MODEL-ADMIT: the run record is never written here and the admission switch must carry a dollar cap',async()=>{
 const profile={id:'test-admin',role:'admin',status:'active',nickname:'Test'};
 const upsert=vi.fn();
 const client={from:()=>({select(){return this;},eq(){return this;},single:async()=>({data:profile,error:null}),upsert})};
 const caller=settingsRouter.createCaller({headers:new Headers(),user:{id:profile.id,app_metadata:{provider:'email'},
  user_metadata:{email_verified:true}},isEmailVerified:true,authProvider:'email',hasSupabaseAdminPrivileges:true,
  supabase:client,supabasePublic:{},supabaseAdmin:{from:()=>({select(){return this;},eq(){return this;},
   single:async()=>({data:null,error:{code:'42501'}})})}} as unknown as Parameters<typeof settingsRouter.createCaller>[0]);
 for(const value of [{version:1,active:null,last:{}},'x'])
  await expect(caller.updateSystemSettings({key:'model_admission_runs',value})).rejects.toMatchObject({code:'BAD_REQUEST'});
 for(const value of [{enabled:true},{enabled:true,maxRunUsd:'-1'},{enabled:true,maxRunUsd:5},'{"enabled":true,"maxRunUsd":"5"}'])
  await expect(caller.updateSystemSettings({key:'model_admission',value})).rejects.toMatchObject({code:'BAD_REQUEST'});
 await expect(caller.updateSystemSettings({key:'model_admission',value:{enabled:true,maxRunUsd:'5'}}))
  .rejects.toMatchObject({code:'SERVICE_UNAVAILABLE'});
 expect(upsert).not.toHaveBeenCalled();
});
