/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Private loopback fixture for browser uploads. Verify the exact signed request (including part length).
import { presignUrl, signRequest } from '../../packages/api/src/lib/fileStore/sigv4.ts';

const keyPattern = /^library-documents\/[a-f0-9-]{36}\/[a-f0-9-]{36}\/(original|text|part-[1-4])$/;

export function verifyLocalRequest(req, url, creds, body) {
  if (!creds || !req.headers.host) return false;
  const signed = new URL(req.url, 'http://' + req.headers.host);
  const q = url.searchParams;
  const header = req.headers.authorization;
  const time = header ? req.headers['x-amz-date'] : q.get('X-Amz-Date');
  const now = new Date(time?.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z'));
  const seconds = header ? 60 : Number(q.get('X-Amz-Expires'));
  const age = Date.now() - now.getTime();
  if (!Number.isFinite(age) || age < -5000 || !Number.isInteger(seconds) || seconds < 1 || seconds > 7200 || age >= seconds*1000) return false;
  const names = header ? /SignedHeaders=([^,]+)/.exec(header)?.[1] : q.get('X-Amz-SignedHeaders');
  if (!names || names.split(';').some(k => typeof req.headers[k] !== 'string')) return false;
  const headers = Object.fromEntries(names.split(';').filter(k => k !== 'host').map(k => [k, req.headers[k]]));
  const input = { method:req.method, url:signed, headers, creds, now };
  if (header) return signRequest({...input, body}).authorization === header;
  for (const k of [...signed.searchParams.keys()]) if (k.startsWith('X-Amz-')) signed.searchParams.delete(k);
  return presignUrl({...input, expiresSeconds:seconds}) === 'http://' + req.headers.host + req.url;
}

export async function libraryObject(req, res, url, key, objects, creds) {
  const deny = (code = 403) => { req.resume(); res.writeHead(code).end(); };
  if (!keyPattern.test(key)) return deny(404);
  const origin = req.headers.origin;
  if (origin && /^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'PUT,GET,HEAD,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,If-None-Match');
  }
  if (req.method === 'OPTIONS') return deny(204);
  const chunks = [];
  let length = 0;
  try {
    for await (const chunk of req) {
      length += chunk.length;
      if (length > 32_000_000) return deny(413);
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (!verifyLocalRequest(req, url, creds, bytes)) return deny();
    const object = objects.get(key);
    if (req.method === 'PUT') {
      if (req.headers['if-none-match'] !== '*') return deny();
      if (object) return deny(412);
      objects.set(key, { bytes, size:length, type:req.headers['content-type'], at:new Date().toISOString() });
      return res.writeHead(200).end();
    }
    if (req.method === 'DELETE') {
      objects.delete(key);
      return res.writeHead(204).end();
    }
    if (!object) return deny(404);
    if (!['GET','HEAD'].includes(req.method)) return deny(405);
    const disposition = url.searchParams.get('response-content-disposition');
    if (disposition) res.setHeader('content-disposition', disposition);
    res.writeHead(200, { 'content-length':object.size, 'content-type':object.type ?? 'application/octet-stream',
      'cache-control':'private, no-store', 'x-content-type-options':'nosniff' });
    res.end(req.method === 'GET' ? object.bytes : undefined);
  } catch { deny(); }
}
