/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { storageFor } from '../../lib/fileStore';
import { cleanOwnPrefix } from '../profileAvatar/erasure';
import type { ErasureStorageAdapter } from '../accountErasure/processor';

const bucket = 'avatar-video';
const uuid = z.string().uuid();
type Part = 'recording.mp4' | 'recording.webm' | 'frame.jpg' | 'voice.wav' | 'result.mp4';
const path = (owner: string, job: string, part: Part) => uuid.parse(owner) + '/' + uuid.parse(job) + '-' + part;

export function createVideoErasureAdapter(client: object): ErasureStorageAdapter {
  return { cleanSubject: owner => cleanOwnPrefix(storageFor(client).from(bucket), owner, key => {
    const name = key.slice(owner.length + 1);
    return key.startsWith(owner + '/') && uuid.safeParse(name.slice(0, 36)).success &&
      /^-(recording\.(mp4|webm)|frame\.jpg|voice\.wav|result\.mp4)$/.test(name.slice(36));
  }, { unknown: 'ERASURE_VIDEO_UNKNOWN', review: 'ERASURE_VIDEO_REVIEW' }) };
}

async function digest(blob: Blob) {
  const hash = createHash('sha256');
  const reader = blob.stream().getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) return hash.digest('hex');
    hash.update(value);
  }
}

// owner and job are service-side identifiers, never an object key supplied by a browser.
export function media(client: object, owner: string, job: string) {
  const folder = storageFor(client).from(bucket);
  const key = (part: Part) => path(owner, job, part);
  return {
    async save(part: Part, data: Blob) {
      const result = await folder.upload(key(part), data, { contentType: data.type, cacheControl: 'private, no-store' });
      if (result.error) {
        // A timeout can happen after the object was committed. Never replace it, even on retry.
        const stored = await folder.info(key(part));
        if (stored.data?.size !== data.size || stored.data.contentType !== data.type) throw new Error('AVATAR_STORE_FAILED');
        const previous = await folder.download(key(part));
        if (!previous.data || await digest(previous.data) !== await digest(data)) throw new Error('AVATAR_STORE_CONFLICT');
      }
      return key(part);
    },
    async result() {
      const result = await folder.createSignedUrl(key('result.mp4'), 300, { download: 'Graylum.mp4' });
      if (result.error) throw new Error('AVATAR_DOWNLOAD_FAILED');
      return result.data.signedUrl;
    },
    async discard(parts: Part[]) {
      if ((await folder.remove(parts.map(key))).error) throw new Error('AVATAR_CLEANUP_FAILED');
    },
  };
}
