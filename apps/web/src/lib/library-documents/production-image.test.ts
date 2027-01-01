/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { afterEach, expect, it, vi } from 'vitest';
import { identifyImage, transferImage } from './production-image';

const endpoint = 'http://127.0.0.1:10291';
const doc = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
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
it('reuses the request on reselect but never mixes different files or names',async()=>{
  setup();
  const first = await identifyImage(image('first'));
  expect((await identifyImage(image('first'))).input).toEqual(first.input);
  expect((await identifyImage(image('second'))).input.requestId).not.toEqual(first.input.requestId);
  expect((await identifyImage(new File(['first'],'new.png',{type:'image/png'}))).input.requestId).not.toEqual(first.input.requestId);
});
it('does not upload again after a lost completion response',async()=>{
  const put = setup();
  const run = vi.fn().mockResolvedValue({status:'ready',documentId:doc,parts:[]});
  await transferImage(await identifyImage(image('first')),run,new AbortController().signal,vi.fn());
  expect(run).toHaveBeenCalledTimes(1);
  expect(put).not.toHaveBeenCalled();
});
it('binds part URLs to the local object and stops on cancellation before publishing',async()=>{
  const put = setup();
  const job = await identifyImage(image('first'));
  const url = endpoint+'/graylum-sim-files/library-documents/'+doc+'/'+doc+'/part-1?X-Amz-Signature='+
    'a'.repeat(64)+'&X-Amz-SignedHeaders=host;if-none-match;content-length';
  const run = vi.fn().mockResolvedValue({status:'uploading',documentId:doc,parts:[{index:0,url}]});
  const controller = new AbortController();
  run.mockResolvedValueOnce({status:'uploading',documentId:doc,parts:[{index:0,url:url.replace('part-1','part-2')}]});
  await expect(transferImage(job,run,controller.signal,vi.fn())).rejects.toThrow();
  expect(put).not.toHaveBeenCalled();
  put.mockImplementationOnce(async()=>{ controller.abort(); return {ok:true}; });
  await expect(transferImage(job,run,controller.signal,vi.fn())).rejects.toThrow();
  expect(put).toHaveBeenCalledTimes(1);
  expect(run.mock.calls.map(([p])=>p.action)).toEqual(['begin','begin']);
});

it('requests each missing URL only after the previous upload, skipping existing parts',async()=>{
  const put = setup();
  const file = new File([new Uint8Array(16_000_001)],'large.png',{type:'image/png'});
  const job = await identifyImage(file);
  const events:string[] = [];
  put.mockImplementation(async(url:string)=>{ events.push(new URL(url).pathname.split('/').at(-1)!); return {ok:true}; });
  const indexes = [0,2];
  await transferImage(job,async({action})=>{
    events.push(action);
    if (action === 'complete') return {status:'ready',documentId:doc,parts:[]};
    const index = indexes.shift()!;
    const url = endpoint+'/graylum-sim-files/library-documents/'+doc+'/'+doc+'/part-'+(index+1)+'?X-Amz-Signature='+
      'a'.repeat(64)+'&X-Amz-SignedHeaders=host;if-none-match;content-length';
    return {status:'uploading',documentId:doc,parts:[{index,url}]};
  },new AbortController().signal,vi.fn());
  expect(events).toEqual(['begin','part-1','begin','part-3','complete']);
});
