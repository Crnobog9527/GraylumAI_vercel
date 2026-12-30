/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { IMAGE_LIMIT, PART_BYTES, imageRequest, type ImageRequest } from '@repo/api/src/shared/productionImage';
import { publicSupabaseUrl } from '../site-config';
import { isSignedStorageUrl } from './signed-url';

async function fingerprint(bytes:ArrayBuffer) {
  const result = await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(result), b => b.toString(16).padStart(2,'0')).join('');
}

export async function identifyImage(file:File) {
  if (!file.size || file.size > IMAGE_LIMIT) throw new Error('IMAGE_SIZE');
  const digest = await fingerprint(await file.arrayBuffer());
  const key = 'image-upload/'+digest+'/'+await fingerprint(new TextEncoder().encode(file.name).buffer);
  const requestId = sessionStorage.getItem(key) ?? crypto.randomUUID();
  const input = imageRequest.safeParse({requestId,digest,bytes:file.size,filename:file.name,contentType:file.type});
  if (!input.success) throw new Error('IMAGE_FORMAT');
  sessionStorage.setItem(key,requestId);
  return {key,input:input.data,file};
}

type Action = {action:'begin'|'complete'|'abort';file:ImageRequest};
type Result = {documentId:string;status:string;parts:Array<{index:number;url:string}>};

export async function transferImage(job:Awaited<ReturnType<typeof identifyImage>>, run:(args:Action)=>Promise<Result>,
  signal:AbortSignal, tell:(text:string)=>void) {
  const {input,file} = job;
  const count = Math.ceil(file.size/PART_BYTES);
  let documentId:string | undefined;
  for (let next = 0; next < count;) {
    signal.throwIfAborted();
    const result = await run({action:'begin',file:input});
    signal.throwIfAborted();
    documentId ??= result.documentId;
    if (result.documentId !== documentId) throw new Error('LIBRARY_UPLOAD_INCOMPLETE');
    if (result.status === 'ready') return;
    if (!result.parts.length) break;
    const {index,url} = result.parts[0]!;
    if (!Number.isInteger(index) || index < next || index >= count) throw new Error('LIBRARY_UPLOAD_INCOMPLETE');
    next = index+1;
    const start = index*PART_BYTES;
    if (!isSignedStorageUrl(url,'upload') || new URL(url).origin !== publicSupabaseUrl() ||
      !new URL(url).pathname.endsWith('/'+documentId+'/part-'+(index+1))) throw new Error('LIBRARY_UPLOAD_UNAVAILABLE');
    tell('正在上传第 '+(index+1)+' / '+count+' 部分…');
    const response = await fetch(url,{method:'PUT',body:file.slice(start,start+PART_BYTES),
      headers:{'If-None-Match':'*'},credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',
      signal:AbortSignal.any([signal,AbortSignal.timeout(175_000)])});
    if (!response.ok && response.status !== 412) throw new Error('LIBRARY_UPLOAD_INCOMPLETE');
  }
  signal.throwIfAborted();
  tell('正在核对图片和保存原件…');
  const result = await run({action:'complete',file:input});
  if (result.status !== 'ready' || result.documentId !== documentId) throw new Error('LIBRARY_UPLOAD_INCOMPLETE');
}
