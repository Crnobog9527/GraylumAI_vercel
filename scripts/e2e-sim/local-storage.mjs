/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// STORAGE-R2: the release preflight's disposable stand-in for the R2 bucket (ticket attachments only), speaking the S3
// requests the app's file store sends: create-once PUT, ListObjectsV2 with a delimiter, DELETE, and presigned GET.
// It checks that each request carries this run's access key id; it does not verify signatures or serve file bytes.
import { libraryObject, verifyLocalRequest } from './library-storage.mjs';
export const LOCAL_BUCKET = 'graylum-sim-files';
const KEY = /^ticket-attachments\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(?:png|jpg|gif|webp)$/i;
const xml = value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function createLocalStorage(accessKeyId, secretAccessKey) {
  const creds = secretAccessKey && { accessKeyId, secretAccessKey, region:'auto', service:'s3' };
  const objects = new Map();
  const signedBy = (req, url) => {
    const header = req.headers.authorization ?? '';
    if (header.startsWith(`AWS4-HMAC-SHA256 Credential=${accessKeyId}/`) && /Signature=[0-9a-f]{64}$/.test(header)) return true;
    return (url.searchParams.get('X-Amz-Credential') ?? '').startsWith(`${accessKeyId}/`)
      && /^[0-9a-f]{64}$/.test(url.searchParams.get('X-Amz-Signature') ?? '');
  };
  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const reply = (status, body = '') => { res.writeHead(status, { 'content-type': 'application/xml' }); res.end(body); };
    if (url.pathname.startsWith('/' + LOCAL_BUCKET + '/library-documents/')) {
      return libraryObject(req, res, url, url.pathname.slice(LOCAL_BUCKET.length + 2), objects, creds);
    }
    if (!signedBy(req, url)) { req.resume(); return reply(403, '<Error><Code>AccessDenied</Code></Error>'); }
    const [, bucket, ...rest] = url.pathname.split('/');
    if (bucket !== LOCAL_BUCKET) { req.resume(); return reply(404, '<Error><Code>NoSuchBucket</Code></Error>'); }
    const key = rest.map(decodeURIComponent).join('/');
    if (!key && req.method === 'GET' && url.searchParams.get('list-type') === '2') {
      if (creds && !verifyLocalRequest(req, url, creds)) return reply(403);
      const prefix = url.searchParams.get('prefix') ?? '', delimiter = url.searchParams.get('delimiter');
      const after = url.searchParams.get('continuation-token') ?? url.searchParams.get('start-after') ?? '';
      const max = Math.min(Number(url.searchParams.get('max-keys') ?? 1000), 1000);
      const entries = new Map();
      for (const name of [...objects.keys()].sort()) {
        if (!name.startsWith(prefix)) continue;
        const cut = delimiter ? name.indexOf(delimiter, prefix.length) : -1;
        entries.set(cut >= 0 ? name.slice(0, cut + 1) : name, cut >= 0 ? 'prefix' : 'key');
      }
      const ordered = [...entries].filter(([name]) => name > after);
      const page = ordered.slice(0, max), truncated = ordered.length > max;
      return reply(200, `<?xml version="1.0"?><ListBucketResult><IsTruncated>${truncated}</IsTruncated>${
        page.filter(([, kind]) => kind === 'key').map(([name]) => `<Contents><Key>${xml(name)}</Key><LastModified>${
          objects.get(name).at}</LastModified><Size>${objects.get(name).size}</Size></Contents>`).join('')}${
        page.filter(([, kind]) => kind === 'prefix').map(([name]) => `<CommonPrefixes><Prefix>${xml(name)}</Prefix></CommonPrefixes>`).join('')}${
        truncated ? `<NextContinuationToken>${xml(page.at(-1)[0])}</NextContinuationToken>` : ''}</ListBucketResult>`);
    }
    if (!KEY.test(key)) { req.resume(); return reply(404, '<Error><Code>NoSuchKey</Code></Error>'); }
    if (req.method === 'PUT') {
      let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > 6 * 1024 * 1024) { req.destroy(); return; } }
      if (req.headers['if-none-match'] === '*' && objects.has(key)) return reply(412, '<Error><Code>PreconditionFailed</Code></Error>');
      objects.set(key, { size, at: new Date().toISOString() });
      return reply(200);
    }
    req.resume();
    if (req.method === 'DELETE') { objects.delete(key); return reply(204); }
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (!objects.has(key)) return reply(404, '<Error><Code>NoSuchKey</Code></Error>');
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': '0' });
      return res.end();
    }
    return reply(405);
  };
}
