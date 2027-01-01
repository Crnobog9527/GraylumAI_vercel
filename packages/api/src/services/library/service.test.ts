/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { grantsOn } from './grants';
import { libraryService } from './service';
import { cleanupLibrary, cleanupOrphanPage } from './cleanup';
import type { LibraryStorage } from './storage';
vi.mock('./grants', () => ({ grantsOn: vi.fn(async () => true) }));
vi.mock('../../middleware/securityChecks',()=>({checkRateLimitAsync:vi.fn()}));
const a='11111111-1111-4111-8111-111111111111';
const id='22222222-2222-4222-8222-222222222222';
const path=`${a}/${id}/original`;
let deleted=false;
let rpc: ReturnType<typeof vi.fn>;
let client: SupabaseClient;
let storage: LibraryStorage;
const row={actor_id:a,document_id:id,original_path:path,text_path:null,status:'deleting',closed:false,
  cleanup:true,original_guard_until:new Date(Date.now()+3600000).toISOString(),text_guard_until:null};
beforeEach(()=>{
  deleted=false;
  rpc=vi.fn(async(name:string)=>{
    if(name==='library_document_read') return deleted ? {error:{message:'LIBRARY_NOT_FOUND'}}
      : {data:{id,filename:'原文件.png',kind:'image',format:'png',path,status:'uploading'}};
    if(name==='library_delete') {deleted=true;return {data:{status:'deleting'}};}
    if(name==='library_cleanup_candidates') return {data:[row]};
    if(name==='library_cleanup_backlog') return {data:{pending:1,overdue:0,oldestDeletedAt:null}};
    if(name==='library_publish') return {data:{status:'ready'}};
    return {data:false};
  });
  client={rpc} as unknown as SupabaseClient;
  storage={signUpload:vi.fn(),signRead:vi.fn(async()=>'signed-private-url'),inspect:vi.fn(),scan:vi.fn(),
    absent:vi.fn(async()=>true),remove:vi.fn()} as unknown as LibraryStorage;
});
describe('library service boundaries',()=>{
  it('searches only through the database function, which binds the actor and escapes the term',async()=>{
    rpc.mockResolvedValueOnce({data:{documents:[],nextCursor:null}});
    const cursor={createdAt:'2026-10-14T00:00:00.000Z',id};
    await libraryService(client,a,storage).search('周报_%',cursor);
    expect(rpc).toHaveBeenCalledWith('library_search',{a,q:'周报_%',after_created_at:cursor.createdAt,after_id:id});
    await libraryService(client,a,storage).search('周报');
    expect(rpc).toHaveBeenLastCalledWith('library_search',{a,q:'周报',after_created_at:null,after_id:null});
  });
  it('publishes image without any content transformation or model call',async()=>{
    vi.mocked(storage.inspect).mockResolvedValue({size:8,contentType:'image/png',bytes:Buffer.from([137,80,78,71,13,10,26,10])});
    await libraryService(client,a,storage).complete(id);
    expect(storage.inspect).toHaveBeenCalledWith(path,false);
    expect(rpc).toHaveBeenCalledWith('library_publish',{a,did:id,actual:8,segments:[]});
  });
  it('forged type clears content before deleting storage and never publishes',async()=>{
    vi.mocked(storage.inspect).mockResolvedValue({size:7,contentType:'image/png',bytes:Buffer.from('<html/>')});
    await expect(libraryService(client,a,storage).complete(id)).rejects.toThrow('LIBRARY_TYPE');
    expect(deleted).toBe(true); expect(rpc.mock.calls.some(c=>c[0]==='library_publish')).toBe(false);
    expect(rpc).toHaveBeenCalledWith('library_cleanup_candidates',{a,n:1,did:id});
  });
  it('denies a signed link after concurrent deletion',async()=>{
    vi.mocked(storage.signRead).mockImplementation(async()=>{deleted=true;return 'must-not-escape';});
    await expect(libraryService(client,a,storage).signedUrl(id,true)).rejects.toThrow('LIBRARY_NOT_FOUND');
  });
  it('never treats uncertain absence/removal as release proof',async()=>{
    vi.mocked(storage.absent).mockResolvedValue(false);
    vi.mocked(storage.remove).mockRejectedValue(new Error('timeout'));
    const result=await cleanupLibrary(client,{actorId:a,storage});
    expect(result.failed).toBe(1);
    expect(rpc.mock.calls.some(c=>c[0]==='library_cleanup_observe')).toBe(false);
    expect(rpc).toHaveBeenCalledWith('library_cleanup_touch',{a,did:id});
  });
  it('observes before attempting retry and after removal',async()=>{
    vi.mocked(storage.absent).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await cleanupLibrary(client,{actorId:a,storage});
    expect(storage.remove).toHaveBeenCalledWith(path);
    expect(storage.absent).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenCalledWith('library_cleanup_observe',{a,did:id,absent:true});
  });
  it('deleting a document cleans its file up on the way without asking for the backlog count',async()=>{
    await expect(libraryService(client,a,storage).remove(id)).resolves.toEqual({status:'deleting'});
    // The same cleanup pass as before: the row is touched and observed absent...
    expect(rpc).toHaveBeenCalledWith('library_cleanup_candidates',{a,n:1,did:id});
    expect(rpc).toHaveBeenCalledWith('library_cleanup_observe',{a,did:id,absent:true});
    // ...but nobody reads the count on this path, so it is not asked for (the cron and account erasure still are).
    expect(rpc.mock.calls.some(c=>c[0]==='library_cleanup_backlog')).toBe(false);
  });
  it('duplicate request cannot mint another upload token',async()=>{
    rpc.mockImplementation(async(name:string)=>({data:name==='library_cleanup_candidates'?[]:
      {documentId:id,status:'uploading',dispatch:false}}));
    const result=await libraryService(client,a,storage).begin({requestId:id,filename:'a.png',contentType:'image/png',bytes:8,purpose:'reference'});
    expect(result.upload).toBeNull(); expect(storage.signUpload).not.toHaveBeenCalled();
  });
});

it('advances a full claimed page with one ownership RPC even when the time budget is exhausted',async()=>{
  const paths=Array.from({length:100},(_,i)=>`${a}/22222222-2222-4222-8222-${String(i).padStart(12,'0')}/original`);
  rpc.mockResolvedValue({data:paths});
  const result=await cleanupOrphanPage(client,storage,{paths,cursor:'next-page'},Date.now()-46000);
  expect(result.complete).toBe(true);
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(rpc).toHaveBeenCalledWith('library_paths_claimed',{paths});
  expect(storage.remove).not.toHaveBeenCalled();
});

it('reaches an orphan behind retained objects without 99 sequential ownership calls',async()=>{
  const paths=Array.from({length:100},(_,i)=>`${a}/22222222-2222-4222-8222-${String(i).padStart(12,'0')}/original`);
  rpc.mockResolvedValue({data:paths.slice(0,99)});
  vi.mocked(storage.absent).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const result=await cleanupOrphanPage(client,storage,{paths,cursor:'next-page'},Date.now()-40000);
  expect(result).toMatchObject({complete:true,orphans:1});
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(storage.remove).toHaveBeenCalledWith(paths[99]);
});

it('does not remove storage when an expired snapshot has already published successfully',async()=>{
  rpc.mockImplementation(async(name:string)=>{
    if(name==='library_cleanup_candidates') return {data:[{...row,status:'uploading',cleanup:false,
      original_guard_until:new Date(Date.now()-1000).toISOString()}]};
    if(name==='library_delete') return {data:{status:'ready'}};
    if(name==='library_cleanup_backlog') return {data:{pending:0,overdue:0,oldestDeletedAt:null}};
    return {data:false};
  });
  await cleanupLibrary(client,{actorId:a,storage});
  expect(rpc).toHaveBeenCalledWith('library_delete',{a,did:id,closed:true,unfinished_only:true,expiry_only:true});
  expect(storage.remove).not.toHaveBeenCalled();
  expect(storage.absent).not.toHaveBeenCalled();
});
it('only explicit erasure candidates use unconditional deletion',async()=>{
  rpc.mockImplementation(async(name:string)=>{
    if(name==='library_cleanup_candidates') return {data:[{...row,status:'ready',closed:true,cleanup:false}]};
    if(name==='library_delete') return {data:{status:'deleting'}};
    if(name==='library_cleanup_backlog') return {data:{pending:1,overdue:0,oldestDeletedAt:null}};
    return {data:false};
  });
  await cleanupLibrary(client,{actorId:a,storage});
  expect(rpc).toHaveBeenCalledWith('library_delete',{a,did:id,closed:true,unfinished_only:false,expiry_only:false});
});

it('requires successful absence of BOTH Word paths before reporting a release observation', async () => {
  const textPath = `${a}/${id}/text`;
  rpc.mockImplementation(async (name: string) => {
    if (name === 'library_cleanup_candidates') return { data: [{ ...row, text_path: textPath }] };
    if (name === 'library_cleanup_backlog') return { data: { pending: 1, overdue: 0, oldestDeletedAt: null } };
    return { data: false };
  });
  vi.mocked(storage.absent).mockImplementation(async p => p === path);
  await cleanupLibrary(client, { actorId: a, storage });
  expect(storage.remove).toHaveBeenCalledWith(textPath);
  expect(rpc).toHaveBeenCalledWith('library_cleanup_observe', { a, did: id, absent: false });
});

it('uses the stored filename for downloads and leaves preview inline',async()=>{
  const service=libraryService(client,a,storage);
  await expect(service.signedUrl(id,false)).resolves.toEqual({url:'signed-private-url',expiresIn:60});
  expect(storage.signRead).toHaveBeenLastCalledWith(path,'原文件.png');
  await service.signedUrl(id,true);
  expect(storage.signRead).toHaveBeenLastCalledWith(path,false);
});
it('does not sign a download when ownership or deletion checks deny the document',async()=>{
  deleted=true;
  await expect(libraryService(client,a,storage).signedUrl(id,false)).rejects.toThrow('LIBRARY_NOT_FOUND');
  expect(storage.signRead).not.toHaveBeenCalled();
});
it('does not return a download link after concurrent deletion',async()=>{
  vi.mocked(storage.signRead).mockImplementation(async()=>{deleted=true;return 'must-not-escape';});
  await expect(libraryService(client,a,storage).signedUrl(id,false)).rejects.toThrow('LIBRARY_NOT_FOUND');
});

it('lists without cleaning up: the cron and the write paths do that (ARCH-FIX A1)', async () => {
  const library = libraryService(client, a, storage);
  await library.list();
  await library.list(undefined, { createdAt: '2026-10-25T00:00:00Z', id });
  expect(rpc.mock.calls.map(c => c[0])).toEqual(['library_list', 'library_list_page']);
  expect(storage.remove).not.toHaveBeenCalled();
});

it('withholds thumbnails on missing files or deletion during conversion', async () => {
  const service = libraryService(client,a,storage);
  deleted = true;
  await expect(service.thumbnail(id)).rejects.toThrow('LIBRARY_NOT_FOUND');
  expect(storage.inspect).not.toHaveBeenCalled();
  deleted = false;
  const sharp = (await import('sharp')).default;
  const bytes = await sharp({create:{width:4,height:8,channels:3,background:'white'}}).png().toBuffer();
  vi.mocked(storage.inspect).mockImplementationOnce(async () => {
    deleted = true;
    return {bytes,size:bytes.length,contentType:'image/png'};
  });
  await expect(service.thumbnail(id)).rejects.toThrow('LIBRARY_NOT_FOUND');
});

it('rejects thumbnails before document and storage access when the picker is disabled', async () => {
  vi.mocked(grantsOn).mockResolvedValueOnce(false);
  await expect(libraryService(client,a,storage).thumbnail(id)).rejects.toThrow('GROWTH_OFF');
  expect(grantsOn).toHaveBeenCalledWith(client,a);
  expect(rpc).not.toHaveBeenCalled();
  expect(storage.inspect).not.toHaveBeenCalled();
});

it('serializes thumbnail reads across requests and releases the slot on failure', async () => {
  const sharp = (await import('sharp')).default;
  const bytes = await sharp({create:{width:4,height:8,channels:3,background:'white'}}).png().toBuffer();
  let active = 0, peak = 0, count = 0;
  vi.mocked(storage.inspect).mockImplementation(async () => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 2));
    active--;
    if (++count === 1) throw new Error('offline');
    return {bytes,size:bytes.length,contentType:'image/png'};
  });
  const results = await Promise.allSettled(Array.from({length: 21}, () => libraryService(client,a,storage).thumbnail(id)));
  expect(peak).toBe(1);
  expect(count).toBe(20);
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(19);
  expect(results[20]).toMatchObject({status:'rejected',reason:{code:'TOO_MANY_REQUESTS'}});
});
