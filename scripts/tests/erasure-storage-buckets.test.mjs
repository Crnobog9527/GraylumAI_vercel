// DATA-ERASURE T01: every place that opens a file folder opens one account erasure already clears.
// Each storage.from(...) / storageFor(...).from(...) call is checked by its argument: a new call site, or a call in a
// reviewed file that opens anything else, fails here until its erasure path is reviewed and listed.
// STORAGE-R2 (Owner 2026-12-20): the folders are the top folders of the R2 bucket (FILE_KINDS in lib/fileStore), each the
// former Supabase bucket of the same name.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '../..');
const read = file => readFileSync(path.join(root, file), 'utf8');

// Bucket -> how account erasure removes its objects.
const ERASED_BUCKETS = {
  'avatar-video': 'packages/api/src/services/avatarVideo/storage.ts',
  'ticket-attachments': 'packages/api/src/services/accountErasure/storage.ts',
  'library-documents': 'packages/api/src/services/library/erasure.ts',
  // PROFILE-AVATAR: everything under <profile id>/ is deleted after the library, before Auth deletion.
  'profile-avatars': 'packages/api/src/services/profileAvatar/erasure.ts',
  // Chat photos (Owner 2026-11-13): everything under <profile id>/ (also deleted with each conversation).
  'chat-photos': 'packages/api/src/services/chatPhotos/photos.ts',
};
// Reviewed call sites -> argument passed to storage.from -> where that argument is defined.
// A string literal needs no definition; an identifier must resolve to `const NAME = '<bucket>'` in that file.
const CALL_SITES = {
  'packages/api/src/services/avatarVideo/storage.ts': { bucket: 'packages/api/src/services/avatarVideo/storage.ts' },
  'apps/web/src/app/api/upload/upload-intent.ts': { "'ticket-attachments'": null },
  'packages/api/src/lib/ticketAttachments.ts': { TICKET_ATTACHMENT_BUCKET: 'packages/api/src/lib/ticketAttachments.ts' },
  'packages/api/src/services/accountErasure/storageTransport.ts': { bucket: 'packages/api/src/services/accountErasure/storageTransport.ts' },
  'packages/api/src/services/library/storage.ts': { BUCKET: 'packages/api/src/services/library/content.ts' },
  'packages/api/src/services/profileAvatar/erasure.ts': { AVATAR_BUCKET: 'packages/api/src/services/profileAvatar/storage.ts' },
  'packages/api/src/services/profileAvatar/storage.ts': { AVATAR_BUCKET: 'packages/api/src/services/profileAvatar/storage.ts' },
  'packages/api/src/services/chatPhotos/photos.ts': { CHAT_PHOTO_BUCKET: 'packages/api/src/services/chatPhotos/photos.ts' },
  'packages/api/src/services/chatPhotos/grant.ts': { CHAT_PHOTO_BUCKET: 'packages/api/src/services/chatPhotos/photos.ts' },
  // Daily cleanup only removes ticket attachments that nothing refers to (ARCH-FIX B2).
  'packages/api/src/services/ticketAttachmentCleanup.ts': { TICKET_ATTACHMENT_BUCKET: 'packages/api/src/lib/ticketAttachments.ts' },
};

const sources = () => execFileSync('git', ['ls-files', '--', ':(glob)apps/*/src/**', ':(glob)packages/*/src/**'], { cwd: root, encoding: 'utf8' })
  .split('\n').filter(file => /\.(ts|tsx|mjs|js)$/.test(file) && !/(\.test\.|\.integration\.|__tests__\/)/.test(file));
const storageCalls = source => [...source.matchAll(/(?:\bstorage|\bstorageFor\([^()]*\))\s*\.\s*from\s*\(\s*([^)]*?)\s*\)/g)]
  .map(match => match[1]);
function resolveBucket(argument, definedIn) {
  const literal = /^'([a-z0-9-]+)'$/.exec(argument);
  if (literal) return definedIn === null ? literal[1] : undefined;
  if (!/^[A-Za-z_]\w*$/.test(argument) || !definedIn) return undefined;
  return new RegExp(`\\bconst\\s+${argument}\\s*=\\s*'([a-z0-9-]+)'`).exec(read(definedIn))?.[1];
}

test('every storage.from call site is reviewed for account erasure', () => {
  const found = sources().filter(file => storageCalls(read(file)).length > 0);
  assert.deepEqual(found.sort(), Object.keys(CALL_SITES).sort());
});

test('every storage.from call opens a bucket that account erasure clears', () => {
  for (const file of Object.keys(CALL_SITES)) {
    const calls = storageCalls(read(file));
    assert.ok(calls.length > 0, `${file} no longer opens Storage; remove it from the list`);
    for (const argument of calls) {
      assert.ok(Object.hasOwn(CALL_SITES[file], argument), `${file}: storage.from(${argument}) is not reviewed`);
      const bucket = resolveBucket(argument, CALL_SITES[file][argument]);
      assert.ok(bucket && ERASED_BUCKETS[bucket], `${file}: storage.from(${argument}) opens ${bucket ?? 'an unknown bucket'}, which erasure does not clear`);
    }
  }
  assert.match(read(ERASED_BUCKETS['ticket-attachments']), /'ticket-attachments'/);
  assert.match(read(ERASED_BUCKETS['library-documents']), /library_erasure_proof/);
  assert.match(read(ERASED_BUCKETS['profile-avatars']), /createAvatarErasureAdapter/);
  assert.match(read(ERASED_BUCKETS['avatar-video']), /createVideoErasureAdapter/);
  assert.match(read('packages/api/src/services/accountErasure/executor.ts'), /createVideoErasureAdapter\(client\)/);
  assert.match(read(ERASED_BUCKETS['chat-photos']), /createChatPhotoErasureAdapter/);
  assert.match(read('packages/api/src/services/accountErasure/executor.ts'), /createAvatarErasureAdapter\(client\)/);
  assert.match(read('packages/api/src/services/accountErasure/executor.ts'), /createChatPhotoErasureAdapter\(client\)/);
});

test('a call in a reviewed file that opens another bucket is caught', () => {
  const file = 'apps/web/src/app/api/upload/upload-intent.ts';
  const source = `${read(file)}\nclient.storage.from('unhandled-private-files');`;
  assert.deepEqual(storageCalls(source).filter(argument => !Object.hasOwn(CALL_SITES[file], argument)), ["'unhandled-private-files'"]);
  assert.equal(resolveBucket('BUCKET', null), undefined);
  assert.equal(resolveBucket("'library-documents'", 'packages/api/src/services/library/content.ts'), undefined);
});

test('every folder of the file store is one account erasure clears, and no other', () => {
  const kinds = /export const FILE_KINDS = \[([^\]]*)\]/.exec(read('packages/api/src/lib/fileStore/index.ts'))?.[1];
  assert.ok(kinds, 'FILE_KINDS is declared');
  assert.deepEqual([...kinds.matchAll(/'([a-z0-9-]+)'/g)].map(m => m[1]).sort(), Object.keys(ERASED_BUCKETS).sort());
});

test('the R2 form of a call is recognized', () => {
  assert.deepEqual(storageCalls("storageFor(input.client)\n  .from(CHAT_PHOTO_BUCKET); client.storage.from('x')"),
    ['CHAT_PHOTO_BUCKET', "'x'"]);
});

test('no code creates a bucket on its own', () => {
  const creates = sources().filter(file => /\b(createBucket|updateBucket)\s*\(/.test(read(file)));
  assert.deepEqual(creates, []);
});
