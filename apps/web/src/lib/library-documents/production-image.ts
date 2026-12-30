/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { IMAGE_LIMIT, PART_BYTES, imageRequest, type ImageRequest } from '@repo/api/src/shared/productionImage';
import { publicSupabaseUrl } from '../site-config';
import { isSignedStorageUrl } from './signed-url';

export async function identifyImage(file:File, businessId:string) {
  if (!file.size || file.size > IMAGE_LIMIT) throw new Error('IMAGE_SIZE');
  const result = await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
  const digest = Array.from(new Uint8Array(result), b => b.toString(16).padStart(2,'0')).join('');
  const key = 'image-upload/'+businessId+'/'+digest;
  const requestId = sessionStorage.getItem(key) ?? crypto.randomUUID();
  const input = imageRequest.safeParse({businessId,requestId,digest,bytes:file.size,filename:file.name,contentType:file.type});
  if (!input.success) throw new Error('IMAGE_FORMAT');
  sessionStorage.setItem(key,requestId);
  return {key,input:input.data,file};
}

type Action = {action:'begin'|'complete'|'abort';file:ImageRequest};
type Result = {documentId:string;status:string;parts:Array<{index:number;url:string}>};

export async function transferImage(job:Awaited<ReturnType<typeof identifyImage>>, run:(args:Action)=>Promise<Result>,
  signal:AbortSignal, tell:(text:string)=>void) {
  const {input,file} = job;
  const {parts,status,documentId} = await run({action:'begin',file:input});
  if (status === 'ready') return;
  for (const {index,url} of parts) {
    signal.throwIfAborted();
    const start = index*PART_BYTES;
    if (!isSignedStorageUrl(url,'upload') || new URL(url).origin !== publicSupabaseUrl() ||
      !new URL(url).pathname.endsWith('/'+documentId+'/part-'+(index+1))) throw new Error('LIBRARY_UPLOAD_UNAVAILABLE');
    tell('正在上传第 '+(index+1)+' / '+Math.ceil(file.size/PART_BYTES)+' 部分…');
    const response = await fetch(url,{method:'PUT',body:file.slice(start,start+PART_BYTES),
      headers:{'If-None-Match':'*'},credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',
      signal:AbortSignal.any([signal,AbortSignal.timeout(60_000)])});
    if (!response.ok && response.status !== 412) throw new Error('LIBRARY_UPLOAD_INCOMPLETE');
  }
  signal.throwIfAborted();
  tell('正在核对图片和保存原件…');
  const result = await run({action:'complete',file:input});
  if (result.status !== 'ready' || result.documentId !== documentId) throw new Error('LIBRARY_UPLOAD_INCOMPLETE');
}
