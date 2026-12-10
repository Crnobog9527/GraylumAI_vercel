/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {afterEach,it,expect,vi} from 'vitest';
import type {NextRequest} from 'next/server';
const mocks=vi.hoisted(()=>({context:vi.fn(),handle:vi.fn(),auth:vi.fn(),admin:vi.fn(),log:vi.fn()}));
vi.mock('@trpc/server/adapters/fetch',()=>({fetchRequestHandler:mocks.handle}));
vi.mock('@repo/api/src/trpc',async importOriginal=>({...await importOriginal<Record<string,unknown>>(),createTRPCContext:mocks.context}));
vi.mock('@/lib/server-log',()=>({logServerError:mocks.log}));
vi.mock('@repo/api/src/root',()=>({appRouter:{}}));
vi.mock('@supabase/ssr',async original=>({...await original<typeof import('@supabase/ssr')>(),createServerClient:mocks.auth}));
vi.mock('@supabase/supabase-js', async original => ({
 ...await original<typeof import('@supabase/supabase-js')>(), createClient: mocks.admin,
}));
vi.mock('@/lib/site-config',()=>({resolveSupabaseCookieOptions:()=>({})}));
import {POST,maxDuration} from './route';
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();vi.clearAllMocks();});
it('starts the shared batch budget before auth and pins the platform limit to 300 seconds',async()=>{
 let clock=10;vi.spyOn(performance,'now').mockImplementation(()=>clock);
 vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','SYNTHETIC');
 mocks.auth.mockReturnValue({auth:{getUser:async()=>{clock+=50_000;return {data:{user:{id:'synthetic'}}};}}});
 mocks.admin.mockReturnValue({from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{value:false},error:null})})})})});
 mocks.context.mockImplementation(async opts=>opts);
 mocks.handle.mockImplementation(async({createContext})=>{
  const first=await createContext();clock+=100_000;const second=await createContext();
  expect(first.runtimeBudget).toBe(second.runtimeBudget);
  expect(first.runtimeBudget.workDeadline).toBe(265_010);
  expect(second.runtimeBudget.remainingPersistence()).toBe(135_000);
  expect(()=>second.runtimeBudget.assertCanStart(120_000)).toThrow('TIME_BUDGET');
  return new Response('bounded');
 });
 const req={url:'http://localhost/api/trpc/runtime.execute,runtime.execute',headers:new Headers(),cookies:{getAll:()=>[]}} as unknown as NextRequest;
 expect(await (await POST(req)).text()).toBe('bounded');expect(maxDuration).toBe(300);
 expect(mocks.auth.mock.calls[0]?.[2].global.fetch).toBeTypeOf('function');
 expect(mocks.admin.mock.calls[0]?.[2].global.fetch).toBeTypeOf('function');
});

it('starts a fresh secret scope for each HTTP request and retains it for response async work', async () => {
 const {getPlatformSecret,resetPlatformSecretCacheForTests}=await import('../../../../../../../packages/api/src/services/platformSecrets/reader');
 resetPlatformSecretCacheForTests();
 vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','SYNTHETIC');
 mocks.auth.mockReturnValue({auth:{getUser:async()=>({data:{user:{id:'synthetic'}}})}});
 mocks.admin.mockReturnValue({from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{value:false},error:null})})})})});
 let value:string|null='synthetic-old';
 const rpc=vi.fn(()=>({abortSignal:async()=>({data:value,error:null})}));
 const db={rpc} as never;
 const read=()=>getPlatformSecret(db,'openrouter',{fresh:true});
 mocks.handle.mockImplementation(async()=>{
  const first=await read();
  const work=(async()=>{
   await new Promise(resolve=>setTimeout(resolve,0));
   value='changed-inside-response';
   const second=await read();
   expect(second.value).toBe(first.value);
  })();
  return new Response(new ReadableStream({async start(controller){await work;controller.enqueue(new TextEncoder().encode('done'));controller.close();}}));
 });
 const req=()=>({url:'http://localhost/api/trpc/opc.mentorTurnStream',headers:new Headers(),cookies:{getAll:()=>[]}} as unknown as NextRequest);
 expect(await(await POST(req())).text()).toBe('done');
 expect(rpc).toHaveBeenCalledTimes(1);
 value='synthetic-replacement';
 expect(await(await POST(req())).text()).toBe('done');
 expect(rpc).toHaveBeenCalledTimes(2);
 value=null;
 await expect(POST(req())).rejects.toMatchObject({code:'PLATFORM_SECRET_NOT_CONFIGURED'});
 expect(rpc).toHaveBeenCalledTimes(3);
});

it('reads the maintenance decision once per request, including an immediate administrator change', async () => {
 vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','SYNTHETIC');
 let role = 'user';
 const auth = {from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{role},error:null})})})})};
 mocks.auth.mockReturnValue({auth:{getUser:async()=>({data:{user:{id:'synthetic'}}})},...auth});
 let maintenance=false;
 const reads=vi.fn(async()=>({data:{value:maintenance},error:null}));
 mocks.admin.mockReturnValue({from:()=>({select:()=>({eq:()=>({maybeSingle:reads})})})});
 mocks.handle.mockImplementation(async()=>new Response('handled'));
 const {NextRequest} = await import('next/server');
 const req=()=>new NextRequest('http://localhost/api/trpc/runtime.start', {method:'POST'});
 expect((await POST(req())).status).toBe(200);
 maintenance=true;
 expect((await POST(req())).status).toBe(503);
 role='admin';
 expect((await POST(req())).status).toBe(200);
 expect(reads).toHaveBeenCalledTimes(3);
});

it('logs every tRPC 503 with the rejecting layer and no private error text',async()=>{
 const {TRPCError}=await import('@trpc/server');
 vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','SYNTHETIC');
 vi.spyOn(Date,'now').mockReturnValue(20_000_000_000_000);
 mocks.auth.mockReturnValue({auth:{getUser:async()=>({data:{user:{id:'synthetic'}}})}});
 mocks.admin.mockReturnValue({from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{value:false},error:null})})})})});
 mocks.handle.mockImplementation(async({onError})=>{
  expect(onError).toBeTypeOf('function');
  onError({path:'account.conversationErasure',error:new TRPCError({code:'SERVICE_UNAVAILABLE',message:'PRIVATE database body'})});
  return new Response('refused',{status:503});
 });
 const req={url:'http://localhost/api/trpc/account.conversationErasure',nextUrl:{pathname:'/api/trpc/account.conversationErasure'},
  headers:new Headers(),cookies:{getAll:()=>[]}} as unknown as NextRequest;
 expect((await POST(req)).status).toBe(503);
 expect(mocks.log).toHaveBeenCalledWith('api','trpc_service_unavailable',{
  procedure:'account.conversationErasure',reasonCode:'PROCEDURE_UNAVAILABLE',
 });
 expect(JSON.stringify(mocks.log.mock.calls)).not.toContain('PRIVATE');
});

it('refuses a batch over the cap before any login or database read, whatever the last name ends with', async () => {
 const calls=Array.from({length:11},()=>'settings.getSystemSettings').join(',');
 for(const url of [`http://localhost/api/trpc/${calls}?batch=1`,`http://localhost/api/trpc/${calls},x.png?batch=1`]){
  const res=await POST({url,headers:new Headers(),cookies:{getAll:()=>[]}} as unknown as NextRequest);
  expect(res.status).toBe(400);
 }
 expect(mocks.auth).not.toHaveBeenCalled();
 expect(mocks.admin).not.toHaveBeenCalled();
 expect(mocks.handle).not.toHaveBeenCalled();
});

it('returns refreshed session chunks and private cache headers on allowed and maintenance-denied replies', async () => {
 vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','SYNTHETIC');
 vi.resetModules();
 const {POST: postWithFreshCache}=await import('./route');
 let now=40_000_000_000_000;
 vi.spyOn(Date,'now').mockImplementation(()=>now);
 for (const maintenance of [false,true]) {
  mocks.auth.mockImplementation((_url,_key,{cookies})=>({
   auth:{getUser:async()=>{
    cookies.setAll(['a','b'].map((value,i)=>({name:`sb-test-auth-token.${i}`,value,options:{path:'/',httpOnly:true}})),
     {'Cache-Control':'private, no-store'});
    return {data:{user:{id:'synthetic'}}};
   }},
   from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{role:'user'}})})})}),
  }));
  mocks.admin.mockReturnValue({from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{value:maintenance},error:null})})})})});
  mocks.handle.mockResolvedValue(new Response('ok'));
  const {NextRequest}=await import('next/server');
  const response=await postWithFreshCache(new NextRequest('http://localhost/api/trpc/runtime.choices', {method:'POST'}));
  expect(response.status).toBe(maintenance?503:200);
  expect(response.headers.getSetCookie()).toHaveLength(2);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  now+=3_000;
 }
});

it('writes rotated cookies even when the adapter throws after authentication', async () => {
 const { NextRequest } = await import('next/server');
 mocks.auth.mockImplementation((_url, _key, { cookies }) => ({
  auth: { getUser: async () => {
   cookies.setAll([{ name: 'sb-test-auth-token', value: 'rotated', options: { httpOnly: true } }],
    { 'Cache-Control': 'private, no-store' });
   return { data: { user: { id: 'synthetic' } } };
  } },
 }));
 vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','SYNTHETIC');
 vi.spyOn(Date, 'now').mockReturnValue(50_000_000_000_000);
 mocks.admin.mockReturnValue({from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{value:false}})})})})});
 mocks.handle.mockRejectedValue(new Error('private adapter detail'));
 const response = await POST(new NextRequest('http://localhost/api/trpc/runtime.choices', {method:'POST'}));
 expect(response.status).toBe(500);
 expect(response.headers.getSetCookie()).toEqual([expect.stringContaining('sb-test-auth-token=rotated')]);
 expect(response.headers.get('cache-control')).toBe('private, no-store');
 expect(await response.text()).not.toContain('private adapter detail');
});

it.each(['recovers', 'unavailable', 'signed out'] as const)('retries only transient login failures when %s and ignores client identity hints', async mode => {
 const { NextRequest } = await import('next/server');
 const { AuthRetryableFetchError, AuthSessionMissingError } = await import('@supabase/supabase-js');
 const error = mode === 'signed out' ? new AuthSessionMissingError() : new AuthRetryableFetchError('temporary', 503);
 const failure = { data: { user: null }, error };
 const verified = { id: 'verified-by-auth-service' };
 const getUser = vi.fn().mockResolvedValueOnce(failure)
  .mockResolvedValue(mode === 'recovers' ? { data: { user: verified }, error: null } : failure);
 mocks.auth.mockReturnValue({ auth: { getUser } });
 vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','SYNTHETIC');
 mocks.admin.mockReturnValue({from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{value:false}})})})})});
 mocks.context.mockImplementation(async opts => opts);
 mocks.handle.mockImplementation(async ({ createContext }) => {
  const { user } = await createContext();
  expect(user).toEqual(mode === 'recovers' ? verified : null);
  return new Response(null, { status: user ? 200 : 401 });
 });
 const req = new NextRequest('http://localhost/api/trpc/user.getEntitlements', { method:'POST',
  headers: { 'x-graylum-user-id':'test-admin', 'x-graylum-role':'admin', 'x-graylum-maintenance':'false' } });
 const response = await POST(req);
 expect(response.status).toBe(mode === 'unavailable' ? 503 : mode === 'recovers' ? 200 : 401);
 expect(mocks.auth).toHaveBeenCalledTimes(1);
 expect(getUser).toHaveBeenCalledTimes(mode === 'signed out' ? 1 : 2);
 if (mode === 'unavailable') expect(mocks.handle).not.toHaveBeenCalled();
});

it('lets a full maintenance-allowlisted batch through without a service-role settings lookup', async () => {
 vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','SYNTHETIC');
 mocks.auth.mockReturnValue({auth:{getUser:async()=>({data:{user:null}})}});
 mocks.handle.mockResolvedValue(new Response('ok'));
 const calls=Array.from({length:10},()=>'settings.getSystemSettings').join(',');
 const readSettings = vi.fn(() => { throw new Error('redundant privileged read'); });
 mocks.admin.mockReturnValue({from: readSettings});
 const res=await POST({url:`http://localhost/api/trpc/${calls}?batch=1`,headers:new Headers(),cookies:{getAll:()=>[]}} as unknown as NextRequest);
 expect(readSettings).not.toHaveBeenCalled();
 expect(await res.text()).toBe('ok');
 expect(mocks.handle).toHaveBeenCalledTimes(1);
});

it('shares the settings client with a logged-in GET and trusts only the login service', async () => {
 const { NextRequest } = await import('next/server');
 const { GET } = await import('./route');
 vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'SYNTHETIC');
 const user = { id: 'session-user' };
 const getUser = vi.fn(async () => ({ data: { user } }));
 mocks.auth.mockReturnValue({ auth: { getUser } });
 const read = vi.fn(async () => ({ data: [{ key: 'maintenance_mode', value: false }], error: null }));
 const admin = { from: () => ({ select: () => ({ in: read }) }) };
 mocks.admin.mockReturnValue(admin);
 mocks.context.mockImplementation(async opts => opts);
 mocks.handle.mockImplementation(async ({ createContext }) => {
  const ctx = await createContext();
  expect(ctx.user).toBe(user);
  expect(ctx.supabaseAdmin).toBe(admin);
  expect(ctx.pageReadOnly).toBe(true);
  return new Response('ok');
 });
 const req = new NextRequest('http://localhost/api/trpc/user.getUserProfile,publishMonitor.features?batch=1', {
  headers: { 'x-graylum-user-id': 'client-asserted-id', 'x-graylum-role': 'admin' },
 });
 expect((await GET(req)).status).toBe(200);
 expect(getUser).toHaveBeenCalledTimes(1);
 expect(read).toHaveBeenCalledTimes(1);
 expect(read.mock.calls[0]).toEqual(['key', expect.arrayContaining(['maintenance_mode', 'publish_monitor_enabled'])]);
});
