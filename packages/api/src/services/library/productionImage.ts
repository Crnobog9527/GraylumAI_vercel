/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { TRPCError } from '@trpc/server';
import { r2Client, r2ConfigFromEnv, type R2Client } from '../../lib/fileStore/r2';
import { presignUrl } from '../../lib/fileStore/sigv4';
import { checkRateLimitAsync } from '../../middleware/securityChecks';
import { IMAGE_LIMIT, PART_BYTES, type ImageRequest } from '../../shared/productionImage';
import { workVersionsOn } from '../firstLoopAccess';
import { grantsOn } from './grants';
import { libraryRpc } from './rpc';
import { libraryService } from './service';
import { BUCKET, formatFor, imageParts, verifyHeader } from './content';
import { sweepLibrary } from './cleanup';

type Session = { documentId:string; status:'uploading'|'ready'; expires:string };
const invalid = () => new TRPCError({ code:'BAD_REQUEST', message:'LIBRARY_IMAGE_INVALID' });
const unavailable = () => new TRPCError({ code:'SERVICE_UNAVAILABLE', message:'LIBRARY_UPLOAD_UNAVAILABLE' });

export function imageConfig(env: Record<string,string|undefined> = process.env) {
  if (!workVersionsOn(env) || env.WORKSPACE_IMAGE_UPLOAD !== '1') return null;
  const config = r2ConfigFromEnv(env);
  return config && config.bucket === 'graylum-sim-files' && config.endpoint === env.NEXT_PUBLIC_SUPABASE_URL
    ? config : null;
}

// libvips can expose only the first frame of an APNG. Check the PNG container too.
function checkStaticPng(bytes: Buffer) {
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const next = offset + 12 + bytes.readUInt32BE(offset);
    const chunk = bytes.toString('latin1',offset+4,offset+8);
    if (chunk === 'acTL' || chunk === 'fcTL' || chunk === 'fdAT') throw invalid();
    if (chunk === 'IEND') {
      if (next !== bytes.length || bytes.subarray(offset).toString('hex') !== '0000000049454e44ae426082') throw invalid();
      return;
    }
    offset = next;
  }
  throw invalid();
}

export async function inspectImage(bytes: Buffer, input: ImageRequest) {
  if (bytes.length !== input.bytes || bytes.length > IMAGE_LIMIT ||
    createHash('sha256').update(bytes).digest('hex') !== input.digest) throw invalid();
  const sharp = (await import('sharp')).default;
  try {
    const format = formatFor(input.filename, input.contentType);
    verifyHeader(format, bytes);
    if (format === 'png') checkStaticPng(bytes);
    if (format === 'webp' && bytes.readUInt32LE(4)+8 !== bytes.length) throw invalid();
    const decoder = sharp(bytes, { failOn:'warning', limitInputPixels: 40_000_000 });
    const {format:actual, width, height, pages} = await decoder.metadata();
    if (actual !== format || !width || !height || (pages ?? 1) !== 1) throw invalid();
    // Force pixel decoding, not just a metadata probe. The stored bytes remain untouched.
    await decoder.raw().toBuffer();
    return {width, height};
  } catch { throw invalid(); }
}

function partSize(input: ImageRequest, i: number) {
  return Math.min(PART_BYTES, input.bytes - i*PART_BYTES);
}

async function nextMissing(store: R2Client, keys: string[], input: ImageRequest, expires: string) {
  for (const [i,key] of keys.entries()) {
    const size = partSize(input,i);
    const head = await store.head(key);
    if (head && head.size !== size) throw invalid();
    if (head) continue;
    if (Date.parse(expires) - Date.now() < 240_000) throw new Error('LIBRARY_UPLOAD_EXPIRED');
    const url = presignUrl({creds:store.config.creds, method:'PUT', url:store.objectUrl(key), expiresSeconds:180,
      headers:{'if-none-match':'*', 'content-length':String(size)}});
    // Sign only when the browser is ready to send this part.
    return [{index:i,url}];
  }
  return [];
}

async function seal(store:R2Client, original:string, keys:string[], input:ImageRequest, recheck:()=>Promise<Session>) {
  let decoded;
  if (!await store.head(original)) {
    const bytes = [];
    for (const [i,key] of keys.entries()) {
      if ((await store.head(key))?.size !== partSize(input,i)) throw unavailable();
      bytes.push(Buffer.from(await (await store.get(key)).arrayBuffer()));
    }
    const file = Buffer.concat(bytes);
    decoded = await inspectImage(file,input);
    // Reading four parts and decoding can outlast a cancellation, account closure or the upload window.
    const latest = await recheck();
    if (latest.status === 'ready') return decoded;
    if (Date.parse(latest.expires) - Date.now() < 120_000) throw new Error('LIBRARY_UPLOAD_EXPIRED');
    try {
      await store.put(original,file,{contentType:input.contentType,ifNoneMatch:true,cacheControl:'private, no-store'});
    } catch {
      // Concurrent completion or lost PUT response. Accept only the same immutable bytes.
      if (!await store.head(original)) throw unavailable();
    }
  }
  const info = await store.head(original);
  if (!info || info.size !== input.bytes || info.contentType !== input.contentType) throw invalid();
  const saved = Buffer.from(await (await store.get(original)).arrayBuffer());
  if (!decoded) return inspectImage(saved,input);
  if (saved.length !== input.bytes || createHash('sha256').update(saved).digest('hex') !== input.digest) throw invalid();
  return decoded;
}

export async function uploadImage(db:SupabaseClient, actor:string, input:ImageRequest, action:'begin'|'complete'|'abort') {
  const config = imageConfig();
  if (!config || !await grantsOn(db,actor)) throw new TRPCError({code:'FORBIDDEN',message:'LIBRARY_DISABLED'});
  await checkRateLimitAsync(actor,'api');
  let format;
  try { format = formatFor(input.filename,input.contentType); } catch { throw invalid(); }
  const call = (op:string, measured?:{width:number; height:number}) =>
    libraryRpc<Session>(db,'library_image_upload',{a:actor,p:{...input,format,op,...measured}});
  const remove = (id:string) => libraryService(db,actor).remove(id,true);
  if (action === 'begin') await sweepLibrary(db,{actorId:actor,limit:4,budgetMs:5000});
  const session = await call(action === 'begin' ? 'begin' : action === 'abort' ? 'cancel' : 'lookup');
  const {documentId,status} = session;
  if (status === 'ready') return {documentId,status,parts:[]};
  if (action === 'abort') return {documentId,status:(await remove(documentId)).status,parts:[]};
  const store = r2Client(config);
  const path = actor+'/'+documentId+'/original';
  const keys = imageParts(path,Math.ceil(input.bytes/PART_BYTES)).map(part => BUCKET+'/'+part);
  try {
    if (Date.parse(session.expires) - Date.now() < 120_000) throw new Error('LIBRARY_UPLOAD_EXPIRED');
    if (action === 'begin') {
      const parts = await nextMissing(store,keys,input,session.expires);
      return {documentId,status,parts};
    }
    const measured = await seal(store,BUCKET+'/'+path,keys,input,()=>call('lookup'));
    const result = await call('publish',measured);
    // A lost cleanup response is safe: unclaimed parts are also covered by the library orphan sweep.
    await Promise.allSettled(keys.map(key => store.delete(key)));
    return {documentId,status:result.status,parts:[]};
  } catch (error) {
    if (error instanceof Error &&
      ['LIBRARY_UPLOAD_EXPIRED','LIBRARY_IMAGE_INVALID','LIBRARY_DISABLED','LIBRARY_NOT_FOUND'].includes(error.message)) {
      await remove(documentId);
      throw new TRPCError({code:'BAD_REQUEST',message:error.message});
    }
    if (error instanceof TRPCError) throw error;
    throw unavailable();
  }
}
