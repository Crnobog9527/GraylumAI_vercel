/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { type Heygen, type Identity, providerId } from './heygen';
import type { media } from './storage';

type Store = ReturnType<typeof media>;
type Recording = { recording: Blob; seconds: number; consent: boolean } &
  ({ kind: 'photo'; frame: Blob; audio: Blob } | { kind: 'digital_twin' });
type Resource = Parameters<Heygen['remove']>[0];
export type Receipt = { resource: Resource; id: string };
export const declaration = '我确认已满十八岁，画面和声音均为我本人。我同意将本次录制用于在 HeyGen 创建我的数字分身和生成口播视频。';

// Called only after a job is reserved. Persist each receipt before starting the next external action.
export async function train(api: Heygen, store: Store, job: string, input: Recording,
  record: (entry: Receipt | { agreedAt: string; statement: string; recording: string }) => Promise<void>) {
  const { kind, recording, seconds } = input;
  const mp4 = recording.type === 'video/mp4';
  if (!input.consent || (!mp4 && recording.type !== 'video/webm') || !Number.isFinite(seconds) ||
      seconds < (kind === 'photo' ? 60 : 15) || seconds > 600 || !recording.size || recording.size > 200_000_000) {
    throw new Error('AVATAR_CAPTURE_INVALID');
  }
  const agreedAt = new Date().toISOString();
  const path = await store.save(mp4 ? 'recording.mp4' : 'recording.webm', recording);
  await record({ agreedAt, statement: declaration, recording: path });
  const remember = (id: string) => record({ resource: 'assets', id });
  if (kind === 'photo') {
    await store.save('frame.jpg', input.frame);
    await store.save('voice.wav', input.audio);
  }
  const asset = kind === 'photo'
    ? await api.upload(job + ':frame', input.frame, 'image/jpeg', remember)
    : await api.upload(job + ':footage', recording, mp4 ? 'video/mp4' : 'video/webm', remember);
  const avatar = await api.avatar(job + ':avatar', kind, asset);
  await record({ resource: 'avatars', id: avatar.group });
  let voice = avatar.voice;
  if (kind === 'photo') {
    const audio = await api.upload(job + ':audio', input.audio, 'audio/wav', remember);
    voice = await api.clone(job + ':voice', audio);
  }
  if (!voice) throw new Error('AVATAR_VOICE_UNKNOWN');
  await record({ resource: 'models/audio/voices', id: voice });
  const identity: Identity = { group: avatar.group, look: avatar.look, voice, kind };
  const consentUrl = kind === 'digital_twin' ? await api.consent(job + ':consent', identity.group) : null;
  return { identity, consentUrl };
}

export async function cleanup(api: Heygen, receipts: Receipt[]) {
  for (const resource of ['videos', 'avatars', 'models/audio/voices', 'assets'] as const) {
    for (const item of receipts) if (item.resource === resource) await api.remove(resource, item.id);
  }
}

// Webhooks are hints only. Match to a reserved provider ID, then poll HeyGen for the actual result.
// Never fetch a URL from a callback or trust a callback's duration, user ID or price.
export function verifiedVideo(raw: Uint8Array, signature: string | null, secret: string) {
  if (!secret || !signature || !/^[a-f0-9]{64}$/i.test(signature) || raw.length > 65536) return null;
  const expected = createHmac('sha256', secret).update(raw).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return null;
  try {
    const event = z.object({
      event_type: z.enum(['avatar_video.success', 'avatar_video.fail']),
      event_data: z.object({ video_id: providerId }),
    }).parse(JSON.parse(new TextDecoder().decode(raw)));
    return event.event_data.video_id;
  } catch { return null; }
}

async function download(send: typeof fetch, url: string) {
  const response = await send(url, { redirect: 'error', signal: AbortSignal.timeout(90_000), cache: 'no-store' });
  const size = Number(response.headers.get('content-length'));
  if (response.status !== 200 || !response.body || response.headers.get('content-type')?.split(';')[0] !== 'video/mp4'
      || !Number.isSafeInteger(size) || size < 12 || size > 512_000_000) {
    await response.body?.cancel();
    throw new Error('AVATAR_MEDIA_INVALID');
  }
  const reader = response.body.getReader();
  const chunks: ArrayBuffer[] = [];
  let received = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      received += value.length;
      if (received > size) throw new Error('AVATAR_MEDIA_INVALID');
      chunks.push(value.slice().buffer);
    }
  } finally { await reader.cancel(); }
  const blob = new Blob(chunks, { type: 'video/mp4' });
  if (received !== size || await blob.slice(4, 8).text() !== 'ftyp') throw new Error('AVATAR_MEDIA_INVALID');
  return blob;
}

export async function collect(api: Heygen, video: string, store: Store, send: typeof fetch) {
  const result = await api.poll(video);
  if (result.status !== 'completed') return { status: result.status };
  try {
    const blob = await download(send, result.url);
    const path = await store.save('result.mp4', blob);
    return { status: 'completed' as const, path, seconds: result.seconds };
  } catch { throw new Error('AVATAR_TRANSFER_PENDING'); }
}
