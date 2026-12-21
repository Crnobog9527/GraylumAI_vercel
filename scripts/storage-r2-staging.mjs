/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// One staging snapshot only. No deployment hook. --apply requires separate, recorded Owner approval.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { signRequest } from '../packages/api/src/lib/fileStore/sigv4.ts';
import { assertStagingUrl } from './e2e-core-path/seed-lib.mjs';

const snapshot = '6ab13df86b876d4e97186e7d3bc31de273809a4cebf6e0efd375356a5fef2880';
const hash = data => createHash('sha256').update(data).digest('hex');
const buckets = ['library-documents', 'chat-photos', 'ticket-attachments', 'profile-avatars'];

function validKey(key) {
  const parts = key.split('/');
  return parts.length > 1 && buckets.includes(parts[0]) && parts.every(x => /^[\w.-]+$/.test(x) && x !== '.' && x !== '..');
}

export function backupRows(dir) {
  const [header, ...lines] = readFileSync(join(dir, 'types.csv'), 'utf8').trim().split(/\r?\n/);
  if (header !== 'k,t' || lines.length !== 77) throw Error('Invalid backup list');
  const rows = lines.sort().map(line => {
    const [key, type] = line.split(',');
    if (!validKey(key)) throw Error('Invalid key');
    const data = readFileSync(join(dir, key));
    return [key, type, data.length, hash(data)];
  });
  if (hash(JSON.stringify(rows)) !== snapshot) throw Error('Backup changed');
  return rows;
}

export function stagingStores(env, send = fetch) {
  const base = assertStagingUrl(env.NEXT_PUBLIC_SUPABASE_URL) + '/storage/v1/object';
  const token = env.SUPABASE_SERVICE_ROLE_KEY;
  const { R2_ACCOUNT_ID: account, R2_BUCKET: bucket, R2_ACCESS_KEY_ID: accessKeyId, R2_SECRET_ACCESS_KEY: secretAccessKey } = env;
  if (!token || !accessKeyId || !secretAccessKey || !/^[a-f0-9]{32}$/.test(account) || bucket !== 'graylum-staging-files' || env.R2_ENDPOINT) {
    throw Error('Invalid staging settings');
  }
  const creds = { accessKeyId, secretAccessKey, region: 'auto' };
  const request = async (url, init) => {
    const response = await send(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (response.status !== 200) throw Error('Unexpected storage response');
    return response;
  };
  const supabase = (path, method = 'GET', body) => request(base + path, {
    method, body: JSON.stringify(body),
    headers: { apikey: token, authorization: 'Bearer ' + token, 'content-type': 'application/json', 'accept-encoding': 'identity' },
  });
  return {
    async source(key) {
      return Buffer.from(await (await supabase('/authenticated/' + key)).arrayBuffer());
    },
    async copy(key) {
      const url = new URL('https://' + account + '.r2.cloudflarestorage.com/' + bucket + '/' + key);
      const headers = signRequest({ creds, method: 'GET', url, headers: { 'accept-encoding': 'identity' } });
      return Buffer.from(await (await request(url, { method: 'GET', headers })).arrayBuffer());
    },
    async remove(key) {
      if (!validKey(key)) throw Error('Invalid key');
      const [id, ...parts] = key.split('/');
      const name = parts.join('/');
      const result = await (await supabase('/' + id, 'DELETE', { prefixes: [name] })).json();
      if (!Array.isArray(result) || result.length !== 1 || result[0].name !== name) throw Error('Unconfirmed removal');
    },
  };
}

export async function checkCopies(stores, rows) {
  const summary = {};
  for (const [key, , bytes, digest] of rows) {
    const [old, current] = await Promise.all([stores.source(key), stores.copy(key)]);
    if (hash(old) !== digest || hash(current) !== digest) throw Error('Content mismatch');
    const id = key.split('/')[0];
    const total = summary[id] ??= { count: 0, bytes: 0 };
    total.count++;
    total.bytes += bytes;
  }
  return summary;
}

export function approved(args) {
  if (!args.length) return false;
  if (args.length === 1 && args[0] === '--apply-owner-approved-' + snapshot) return true;
  throw Error('Unknown arguments');
}

export async function run(stores, rows, apply = false) {
  const summary = await checkCopies(stores, rows);
  if (apply) {
    for (const row of rows) {
      await checkCopies(stores, [row]);
      await stores.remove(row[0]);
    }
  }
  return { mode: apply ? 'removed' : 'verified', summary };
}

if (import.meta.main) {
  try {
    const rows = backupRows(process.env.STORAGE_BACKUP_DIR);
    console.log(await run(stagingStores(process.env), rows, approved(process.argv.slice(2))));
  } catch {
    console.error('Stopped. Check staging settings, snapshot and remaining objects before continuing. Do not retry blindly.');
    process.exitCode = 1;
  }
}
