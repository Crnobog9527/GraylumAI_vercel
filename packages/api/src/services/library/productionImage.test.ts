/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import sharp from 'sharp';
import { afterEach, expect, it, vi } from 'vitest';
import { imageRequest, PART_BYTES, type ImageRequest } from '../../shared/productionImage';
import { imageConfig, inspectImage, uploadImage } from './productionImage';
import { r2Client } from '../../lib/fileStore/r2';
import { libraryService } from './service';

vi.mock('./grants', () => ({grantsOn:async () => true}));
vi.mock('../../middleware/securityChecks', () => ({checkRateLimitAsync:vi.fn()}));
const local = 'http://127.0.0.1:1234';
const env = {NODE_ENV:'development',SIM_KEEP_COMPILED:'1',SIM_ORIGIN:local,NEXT_PUBLIC_APP_URL:local,
  NEXT_PUBLIC_SUPABASE_URL:local,WORKSPACE_PLATFORM_POSITION:'1',WORKSPACE_WORK_VERSIONS:'1',WORKSPACE_IMAGE_UPLOAD:'1',
  R2_ENDPOINT:local,R2_BUCKET:'graylum-sim-files',R2_ACCESS_KEY_ID:'test',R2_SECRET_ACCESS_KEY:'test-only'};
afterEach(() => vi.unstubAllEnvs());

function file(bytes:Buffer, format:'jpeg'|'png'|'webp'):ImageRequest {
  return {filename:'image.'+format,bytes:bytes.length,contentType:`image/${format}`,requestId:randomUUID(),
    digest:createHash('sha256').update(bytes).digest('hex')};
}

it('requires explicit isolated loopback configuration', () => {
  expect(imageConfig(env)).toBeTruthy();
  for (const change of [{WORKSPACE_IMAGE_UPLOAD:'0'},{VERCEL:'1'},{R2_ENDPOINT:'https://example.com'},{R2_BUCKET:'real'},
    {NEXT_PUBLIC_SUPABASE_URL:'https://example.com'},{WORKSPACE_WORK_VERSIONS:'0'}]) {
    expect(imageConfig({...env,...change})).toBeNull();
  }
});

it.each(['jpeg','png','webp'] as const)('checks %s type, limits, digest and the complete image',async format => {
  const bytes = await sharp({create:{width:128,height:200,channels:3,background:'green'}}).toFormat(format).toBuffer();
  const input = file(bytes,format);
  expect(await inspectImage(bytes,input)).toEqual({width:128,height:200});
  expect(imageRequest.safeParse({...input,businessId:randomUUID()}).success).toBe(false);
  if (format === 'jpeg') {
    for (const tail of [Buffer.from('SEFT'),Buffer.alloc(16)]) {
      const photo = Buffer.concat([bytes,tail]);
      expect(await inspectImage(photo,file(photo,format))).toEqual({width:128,height:200});
    }
  }
  if (format === 'png') {
    const apng = Buffer.concat([bytes.subarray(0,33),Buffer.from('000000086163544c0000000200000000f38d9370','hex'),bytes.subarray(33)]);
    for (const bad of [apng,Buffer.concat([bytes,bytes.subarray(-12)])]) {
      await expect(inspectImage(bad,file(bad,format))).rejects.toThrow('LIBRARY_IMAGE_INVALID');
    }
  }
  expect(imageRequest.safeParse({...input,bytes:32_000_000}).success).toBe(true);
  expect(imageRequest.safeParse({...input,bytes:32_000_001}).success).toBe(false);
  await expect(inspectImage(bytes,{...input,digest:'0'.repeat(64)})).rejects.toThrow('LIBRARY_IMAGE_INVALID');
  const truncated = bytes.subarray(0,-1);
  await expect(inspectImage(truncated,file(truncated,format))).rejects.toThrow('LIBRARY_IMAGE_INVALID');
  const fake = Buffer.concat([bytes.subarray(0,16),Buffer.alloc(40),bytes.subarray(-12)]);
  await expect(inspectImage(fake,file(fake,format))).rejects.toThrow('LIBRARY_IMAGE_INVALID');
});

it('uploads a 4K file, resumes missing parts only, seals once and downloads identical bytes',async () => {
  const source = new URL('../../../../../scripts/e2e-sim/local-storage.mjs',import.meta.url).href;
  const {createLocalStorage} = await import(source);
  const server = createServer(createLocalStorage(env.R2_ACCESS_KEY_ID,env.R2_SECRET_ACCESS_KEY));
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
  try {
    const endpoint = 'http://127.0.0.1:'+(server.address() as {port:number}).port;
    for (const [key,value] of Object.entries({...env,R2_ENDPOINT:endpoint,NEXT_PUBLIC_SUPABASE_URL:endpoint})) vi.stubEnv(key,value);
    const bytes = await sharp(randomBytes(3840*2160*3),{raw:{width:3840,height:2160,channels:3}}).png({compressionLevel:0}).toBuffer();
    expect(bytes.length).toBeGreaterThan(10_000_000);
    const input = file(bytes,'png');
    const actor = randomUUID(), documentId = randomUUID();
    const path = actor+'/'+documentId+'/original';
    const store = r2Client(imageConfig()!);
    let published = false;
    const rpc = vi.fn(async (name:string,args:{p?:{op:string}}) => {
      if (name==='library_cleanup_candidates') return {data:[]};
      if (name==='library_document_read') return {data:{path,filename:input.filename,kind:'image',format:'png'}};
      if (name!=='library_image_upload') throw new Error(name);
      if (args.p?.op==='publish') published = true;
      return {data:{documentId,status:published?'ready':'uploading',expires:new Date(Date.now()+900000).toISOString()}};
    });
    const send = (action:'begin'|'complete') => uploadImage({rpc} as never,actor,input,action);
    const put = async (url:string,body:Buffer) => (await fetch(url,{method:'PUT',headers:{'If-None-Match':'*'},body:new Uint8Array(body)})).status;
    const first = (await send('begin')).parts[0]!;
    expect(await put(first.url,bytes.subarray(0,100))).toBe(403);
    expect(await put(first.url.replace('part-1','part-2'),bytes.subarray(0,PART_BYTES))).toBe(403);
    expect(await put(first.url,bytes.subarray(0,PART_BYTES))).toBe(200);
    expect(await put(first.url,bytes.subarray(0,PART_BYTES))).toBe(412);
    await expect(send('complete')).rejects.toThrow('LIBRARY_UPLOAD_UNAVAILABLE');
    for (const index of [1,2,3]) {
      const retry = await send('begin');
      expect(retry.parts.map(p=>p.index)).toEqual([index]);
      const {url} = retry.parts[0]!;
      expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe('180');
      expect(await put(url,bytes.subarray(index*PART_BYTES,(index+1)*PART_BYTES))).toBe(200);
    }
    expect((await send('begin')).parts).toEqual([]);
    expect((await send('complete')).status).toBe('ready');
    expect((await send('complete')).status).toBe('ready');
    expect((await store.list({prefix:'library-documents/'})).objects.map(o=>o.key)).toEqual(['library-documents/'+path]);
    await expect(store.put('library-documents/'+path, Buffer.from('changed'),
      {contentType:'image/png',ifNoneMatch:true})).rejects.toMatchObject({status:412});
    const link = await libraryService({rpc} as never,actor).signedUrl(documentId,false);
    expect(Buffer.from(await (await fetch(link.url)).arrayBuffer()).equals(bytes)).toBe(true);
    expect(rpc.mock.calls.filter(([n])=>n==='library_document_read')).toHaveLength(2);
    const service = libraryService({rpc} as never,actor);
    const {jpeg} = await service.thumbnail(documentId);
    expect(jpeg.length).toBeLessThan(100_000);
    expect(await sharp(Buffer.from(jpeg,'base64')).metadata()).toMatchObject({format:'jpeg',width:256,height:144});
    expect(rpc.mock.calls.filter(([n])=>n==='library_document_read')).toHaveLength(4);
  } finally { server.close(); }
},30000);

it('distinguishes expired membership from interrupted storage', async()=>{
  for (const [key,value] of Object.entries(env)) vi.stubEnv(key,value);
  const rpc = vi.fn(async(name:string)=>name==='library_cleanup_candidates' ? {data:[]} :
    {error:{message:'REPORT_MEMBERSHIP_REQUIRED'}});
  await expect(uploadImage({rpc} as never,randomUUID(),file(Buffer.from('x'),'png'),'begin'))
    .rejects.toThrow('LIBRARY_MEMBERSHIP_REQUIRED');
});
