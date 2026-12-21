/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createLocalStorage, LOCAL_BUCKET } from '../e2e-sim/local-storage.mjs';

// STORAGE-R2: the release preflight's bucket stand-in answers the app's S3 requests only for this run's access key.
test('bucket stand-in requires this run\'s key, creates once, lists, deletes and answers presigned reads', async t => {
  const server = createServer(createLocalStorage('sim-key'));
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const key = 'ticket-attachments/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222.png';
  const object = `${origin}/${LOCAL_BUCKET}/${key}`;
  const auth = id => ({ authorization: `AWS4-HMAC-SHA256 Credential=${id}/20261220/auto/s3/aws4_request, SignedHeaders=host, Signature=${'a'.repeat(64)}` });
  const put = (headers) => fetch(object, { method: 'PUT', headers: { ...headers, 'if-none-match': '*' }, body: 'x' });
  assert.equal((await put({})).status, 403);
  assert.equal((await put(auth('other-key'))).status, 403);
  assert.equal((await put(auth('sim-key'))).status, 200);
  assert.equal((await put(auth('sim-key'))).status, 412, 'create-once');
  const list = await fetch(`${origin}/${LOCAL_BUCKET}?list-type=2&prefix=${encodeURIComponent('ticket-attachments/11111111-1111-4111-8111-111111111111/')}&delimiter=%2F`,
    { headers: auth('sim-key') });
  assert.match(await list.text(), /<Key>ticket-attachments\/11111111[^<]+\.png<\/Key>.*<Size>1<\/Size>/);
  const presigned = `${object}?X-Amz-Credential=${encodeURIComponent('sim-key/20261220/auto/s3/aws4_request')}&X-Amz-Signature=${'b'.repeat(64)}`;
  assert.equal((await fetch(presigned)).status, 200);
  assert.equal((await fetch(object)).status, 403, 'an unsigned read is refused');
  assert.equal((await fetch(object, { method: 'DELETE', headers: auth('sim-key') })).status, 204);
  assert.equal((await fetch(presigned)).status, 404);
  assert.equal((await fetch(`${origin}/${LOCAL_BUCKET}/ticket-attachments/../x.png`, { headers: auth('sim-key') })).status, 404);
});
