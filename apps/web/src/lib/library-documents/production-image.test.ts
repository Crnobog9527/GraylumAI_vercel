/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { afterEach, expect, it, vi } from 'vitest';
import { identifyImage, transferImage } from './production-image';

const endpoint = 'http://127.0.0.1:10291';
const brand = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const image = (text:string) => new File([text],'test.png',{type:'image/png'});
function setup() {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL',endpoint);
  const saved = new Map<string,string>();
  vi.stubGlobal('sessionStorage',{getItem:(k:string)=>saved.get(k), setItem:(k:string,v:string)=>saved.set(k,v)});
  const put = vi.fn().mockResolvedValue({ok:true});
  vi.stubGlobal('fetch',put);
  return put;
}
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
it('reuses the request on reselect but never mixes different files or brands',async()=>{
  setup();
  const first = await identifyImage(image('first'),brand);
  expect((await identifyImage(image('first'),brand)).input).toEqual(first.input);
  expect((await identifyImage(image('second'),brand)).input.requestId).not.toEqual(first.input.requestId);
  expect((await identifyImage(image('first'),crypto.randomUUID())).input.requestId).not.toEqual(first.input.requestId);
});
it('does not upload again after a lost completion response',async()=>{
  const put = setup();
  const run = vi.fn().mockResolvedValue({status:'ready',documentId:brand,parts:[]});
  await transferImage(await identifyImage(image('first'),brand),run,new AbortController().signal,vi.fn());
  expect(run).toHaveBeenCalledTimes(1);
  expect(put).not.toHaveBeenCalled();
});
it('binds part URLs to the local object and stops on cancellation before publishing',async()=>{
  const put = setup();
  const job = await identifyImage(image('first'),brand);
  const url = endpoint+'/graylum-sim-files/library-documents/'+brand+'/'+brand+'/part-1?X-Amz-Signature='+
    'a'.repeat(64)+'&X-Amz-SignedHeaders=host;if-none-match;content-length';
  const run = vi.fn().mockResolvedValue({status:'uploading',documentId:brand,parts:[{index:0,url}]});
  const controller = new AbortController();
  run.mockResolvedValueOnce({status:'uploading',documentId:brand,parts:[{index:0,url:url.replace('part-1','part-2')}]});
  await expect(transferImage(job,run,controller.signal,vi.fn())).rejects.toThrow();
  expect(put).not.toHaveBeenCalled();
  put.mockImplementationOnce(async()=>{ controller.abort(); return {ok:true}; });
  await expect(transferImage(job,run,controller.signal,vi.fn())).rejects.toThrow();
  expect(put).toHaveBeenCalledTimes(1);
  expect(run.mock.calls.map(([p])=>p.action)).toEqual(['begin','begin']);
});
