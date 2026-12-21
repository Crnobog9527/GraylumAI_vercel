/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { heygen, type Render, type Identity } from './heygen';
import { cleanup, collect, train, type Receipt } from './workflow';
import { simulationRecovery } from './recovery';
import { estimate } from './estimate';
import { media } from './storage';

// Run the adapter against isolated in-memory fixtures. No user recording, Vault, bucket, network or credit operations.
export async function simulate(input: Render & { kind: Identity['kind'] }) {
  const job = crypto.randomUUID();
  const receipts: Receipt[] = [];
  const blobs = new Map<string, Blob>();
  const store = media({ fileStorage: { from: () => ({
    async upload(path: string, data: Blob) {
      blobs.set(path, data);
      return { error: null };
    },
  }) } }, crypto.randomUUID(), job);
  const assets = new Map<string, { size_bytes: number; mime_type: string }>();
  const quote = estimate(input);
  const { seconds } = quote;
  const ok = (data: unknown) => Response.json({ data });
  const send: typeof fetch = async (url, options) => {
    const path = String(url).split('/v3/')[1];
    if (options?.method === 'DELETE') return ok({});
    if (options?.method === 'PUT') return ok({});
    if (String(url) === 'https://mock.heygen.com/sample') {
      return new Response('0000ftypisom', { headers: { 'content-length': '12', 'content-type': 'video/mp4' } });
    }
    if (path === 'assets/direct-uploads') {
      const id = 'asset' + assets.size;
      const body = JSON.parse(String(options?.body));
      assets.set(id, { size_bytes: body.size_bytes, mime_type: body.content_type });
      return ok({ asset_id: id, upload_url: 'https://mock.s3.amazonaws.com/' + id, upload_headers: {}, max_bytes: 200_000_000 });
    }
    if (path?.endsWith('/complete')) {
      const id = path.split('/')[1]!;
      return ok({ asset_id: id, ...assets.get(id) });
    }
    if (path === 'avatars') return ok({ avatar_item: { id: 'look', default_voice_id: 'voice' }, avatar_group: { id: 'group' } });
    if (path === 'avatars/group/consent') return ok({ url: 'https://mock.heygen.com/consent', avatar_group: { id: 'group' } });
    if (path === 'avatars/group') return ok({ id: 'group', consent_status: 'accepted', status: 'completed' });
    if (path === 'avatars/looks/look') return ok({ id: 'look', group_id: 'group', status: 'completed' });
    if (path === 'models/audio/voices') return ok({ voice_id: 'voice' });
    if (path === 'models/audio/voices/voice') return ok({ voice_id: 'voice', status: 'ACTIVE' });
    if (path === 'videos') return ok({ video_id: 'sample' });
    if (path === 'videos/sample') return ok({ id: 'sample', status: 'completed', video_url: 'https://mock.heygen.com/sample', duration: seconds });
    throw new Error('UNEXPECTED_SIMULATION_REQUEST');
  };
  const api = heygen('simulation', send);
  const sample = (type: string) => new Blob(['sample'], { type });
  const { identity } = await train(api, store, job, {
    consent: true, seconds: 60, recording: sample('video/mp4'),
    ...(input.kind === 'photo' ? { kind: 'photo', frame: sample('image/jpeg'), audio: sample('audio/wav') } : { kind: 'digital_twin' }),
  }, async receipt => { if ('resource' in receipt) receipts.push(receipt); });
  const id = await api.render(job, identity, input);
  receipts.push({ resource: 'videos', id });
  let storedSeconds = 0;
  const recovery = simulationRecovery({
    videoId: id, startedAt: Date.now(), quote,
    collect: async () => {
      const result = await collect(api, id, store, send);
      if (result.status === 'completed' && blobs.has(result.path)) storedSeconds = result.seconds;
      return result;
    },
  });
  const preview = await recovery.poll();
  if (preview.action !== 'settle' || !storedSeconds) {
    throw new Error('INCOMPLETE_SIMULATION');
  }
  await cleanup(api, receipts);
  return { seconds: storedSeconds, credits: preview.credits };
}
