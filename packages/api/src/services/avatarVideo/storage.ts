/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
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

// owner and job are service-side identifiers, never an object key supplied by a browser.
export function media(client: object, owner: string, job: string) {
  const folder = storageFor(client).from(bucket);
  const key = (part: Part) => path(owner, job, part);
  return {
    async save(part: Part, data: Blob) {
      const result = await folder.upload(key(part), data, { contentType: data.type, cacheControl: 'private, no-store' });
      if (result.error) throw new Error('AVATAR_STORE_FAILED');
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
