/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { folder } from '../../lib/fileStore';
import { r2Client } from '../../lib/fileStore/r2';
import { libraryStorage } from './storage';
const path='11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222/original';
function setup() {
 const bucket={listV2:vi.fn(),info:vi.fn(),remove:vi.fn(),createSignedUrl:vi.fn(),createSignedUploadUrl:vi.fn()};
 const from=vi.fn(()=>bucket);
 return {bucket,from,store:libraryStorage({fileStorage:{from}} as unknown as SupabaseClient)};
}
afterEach(()=>vi.unstubAllGlobals());
describe('private library Storage adapter',()=>{
 it('checks successful complete listing instead of interpreting an error as absence',async()=>{
  const {store,bucket}=setup();
  bucket.listV2.mockResolvedValue({error:{message:'not authorized'}});
  await expect(store.absent(path)).rejects.toThrow('LIBRARY_STORAGE_UNAVAILABLE');
  bucket.listV2.mockResolvedValue({data:{hasNext:false,nextCursor:null,folders:[],objects:[]}});
  expect(await store.absent(path)).toBe(true);
  bucket.listV2.mockResolvedValue({data:{hasNext:true,nextCursor:'next',folders:[],objects:[{id:'object',key:path}]}});
  await expect(store.absent(path)).rejects.toThrow('LIBRARY_STORAGE_UNAVAILABLE');
 });
 it('malformed provider identities cannot become absence proof',async()=>{
  const {store,bucket}=setup();
  bucket.listV2.mockResolvedValue({data:{hasNext:false,folders:[],objects:[{id:'object'}]}});
  await expect(store.absent(path)).rejects.toThrow('LIBRARY_STORAGE_UNAVAILABLE');
 });
 it('does not mistake an adjacent path for the exact object',async()=>{
  const {store,bucket}=setup();
  bucket.listV2.mockResolvedValue({data:{hasNext:false,folders:[],objects:[{id:'object',key:path+'-other'}]}});
  expect(await store.absent(path)).toBe(true);
 });
 it('uses the private bucket, no overwrite, sixty-second signatures and attachment downloads',async()=>{
  const {store,bucket,from}=setup();
  bucket.createSignedUrl.mockResolvedValue({data:{signedUrl:'https://storage.test/object/sign/library-documents/original?token=secret'}});
  bucket.createSignedUploadUrl.mockResolvedValue({data:{signedUrl:'upload',token:'secret'}});
  await store.signRead(path,'原文件.png'); await store.signRead(path,false); await store.signUpload(path);
  expect(from).toHaveBeenCalledWith('library-documents');
  expect(bucket.createSignedUrl.mock.calls).toEqual([[path,60,{download:'原文件.png'}],[path,60,{}]]);
  expect(bucket.createSignedUploadUrl).toHaveBeenCalledWith(path,{upsert:false});
 });
 it('does not read a file over the actual byte limit',async()=>{
  const {store,bucket}=setup();
  bucket.info.mockResolvedValue({data:{size:10_000_001,contentType:'image/png'}});
  await expect(store.inspect(path,false)).rejects.toThrow('LIBRARY_SIZE');
  expect(bucket.createSignedUrl).not.toHaveBeenCalled();
 });
 it('reads only image magic even when a server ignores Range; does not decode it',async()=>{
  const {store,bucket}=setup();
  bucket.info.mockResolvedValue({data:{size:1_000_000,contentType:'image/png'}});
  bucket.createSignedUrl.mockResolvedValue({data:{signedUrl:'https://storage.test/private'}});
  const fetch=vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(new Uint8Array(1_000_000)));
  vi.stubGlobal('fetch',fetch);
  const file=await store.inspect(path,false);
  expect(file.bytes.length).toBe(32);
  expect(fetch.mock.calls[0][1]).toMatchObject({headers:{Range:'bytes=0-31','Accept-Encoding':'identity'},redirect:'error',cache:'no-store'});
 });
 it('refuses arbitrary URL/path before making a provider call',async()=>{
  const {store,bucket}=setup();
  await expect(store.signRead('https://example.test','file.txt')).rejects.toThrow();
  await expect(store.remove('../outside')).rejects.toThrow();
  expect(bucket.remove).not.toHaveBeenCalled();expect(bucket.createSignedUrl).not.toHaveBeenCalled();
 });
});

 // The real R2 folder: the saved name is one signed response-content-disposition parameter, encoded exactly once.
 const real=()=>libraryStorage({fileStorage:{from:(kind:string)=>folder(r2Client({endpoint:'https://acct.r2.cloudflarestorage.com',
  bucket:'graylum-test',creds:{accessKeyId:'test-id',secretAccessKey:'test-secret',region:'auto'}}),kind)}} as unknown as SupabaseClient);
 const savedName=(url:URL)=>{
  const value=url.searchParams.get('response-content-disposition')!;
  expect(value.startsWith("attachment; filename*=UTF-8''")).toBe(true);
  return decodeURIComponent(value.slice("attachment; filename*=UTF-8''".length));
 };
 it.each([
  '中文报告 2026.pdf', 'notes &token=attacker#fragment?.txt', '100%+完成;"quoted".docx',
  'literal%0d%0aX-Header%3Ayes.txt', '<img src=x onerror=alert(1)>.txt',
 ])('keeps %s as one literal filename inside the signature', async filename => {
  const url=new URL(await real().signRead(path,filename));
  expect(savedName(url)).toBe(filename);
  expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('host');
  expect(url.searchParams.get('X-Amz-Expires')).toBe('60');
  expect(url.hash).toBe('');
  expect(url.pathname).toBe('/graylum-test/library-documents/'+path);
 });
 it('neutralizes header controls and path separators in stored filenames',async()=>{
  const url=new URL(await real().signRead(path,'../evil\\name\r\nX-Test:yes\0.txt'));
  expect(savedName(url)).toBe('.._evil_name__X-Test:yes_.txt');
 });
 it('keeps previews inline and uses a safe fallback for an empty legacy name',async()=>{
  const inline=new URL(await real().signRead(path,false));
  expect(inline.searchParams.has('response-content-disposition')).toBe(false);
  expect(savedName(new URL(await real().signRead(path,'')))).toBe('download');
 });
 it('signs uploads that can only create the object, for two hours',async()=>{
  const url=new URL((await real().signUpload(path)).signedUrl);
  expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('host;if-none-match');
  expect(url.searchParams.get('X-Amz-Expires')).toBe('7200');
 });

it('allows an empty PDF text object only on the full text path, never an original', async()=>{
 const {store,bucket}=setup();
 bucket.info.mockResolvedValue({data:{size:0,contentType:'text/plain'}});
 bucket.createSignedUrl.mockResolvedValue({data:{signedUrl:'https://storage.test/private'}});
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(new Uint8Array(0))));
 const textPath=path.replace('/original','/text');
 expect((await store.inspect(textPath,true,true)).bytes.length).toBe(0);
 await expect(store.inspect(textPath,true)).rejects.toThrow('LIBRARY_SIZE');
 await expect(store.inspect(path,true,true)).rejects.toThrow('LIBRARY_STORAGE_UNAVAILABLE');
});
