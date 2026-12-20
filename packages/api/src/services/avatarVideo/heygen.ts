/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';

export const providerId = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
const state = z.enum(['processing', 'pending_consent', 'failed', 'completed']);
export type AssetType = 'video/mp4' | 'video/webm' | 'image/jpeg' | 'audio/wav';
export type Identity = { group: string; look: string; voice: string; kind: 'photo' | 'digital_twin' };
export type Render = { script: string; quality: 'standard' | 'turbo'; ratio: '9:16' | '16:9' | '1:1' };

export class ProviderError extends Error {
  constructor(readonly outcome: 'rejected' | 'unknown' | 'unavailable') {
    super('AVATAR_PROVIDER_' + outcome.toUpperCase());
  }
}

function check(value: unknown): asserts value {
  if (!value) throw new ProviderError('unknown');
}

function trusted(raw: string, target: 'upload' | 'consent' | 'video') {
  const u = URL.parse(raw);
  check(u && u.protocol === 'https:' && !u.username && !u.password && !u.port);
  const heygen = u.hostname === 'heygen.com' || u.hostname.endsWith('.heygen.com');
  const s3 = /^[a-z0-9.-]+\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/.test(u.hostname);
  check(target === 'upload' ? s3 : target === 'video' ? heygen || s3 : heygen);
  return u.href;
}

const file = (id: string) => ({ type: 'asset_id', asset_id: providerId.parse(id) });

// Inject transport explicitly. Mutations are never retried here, including timeouts and 409 in-progress.
export function heygen(key: string, send: typeof fetch) {
  async function call<T>(path: string, schema: z.ZodType<T>, keyId?: string, input?: unknown): Promise<T> {
    try {
      const headers = new Headers({ 'x-api-key': key, 'content-type': 'application/json' });
      if (keyId) headers.set('Idempotency-Key', z.string().regex(/^[\w:.-]{1,255}$/).parse(keyId));
      const response = await send('https://api.heygen.com/v3/' + path, {
        method: input === undefined ? 'GET' : 'POST', headers, body: JSON.stringify(input),
        redirect: 'error', signal: AbortSignal.timeout(20_000), cache: 'no-store',
      });
      if (!response.ok) {
        await response.body?.cancel();
        if ([400, 422].includes(response.status)) throw new ProviderError('rejected');
        throw new ProviderError(input === undefined ? 'unavailable' : 'unknown');
      }
      const parsed = schema.safeParse((await response.json())?.data);
      check(parsed.success);
      return parsed.data;
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError(input === undefined ? 'unavailable' : 'unknown');
    }
  }

  return {
    async upload(request: string, blob: Blob, mime: AssetType, remember: (id: string) => Promise<void>) {
      check(blob.size > 0 && blob.size <= 200_000_000 && blob.type === mime);
      const slot = await call('assets/direct-uploads', z.object({
        asset_id: providerId, upload_url: z.string(), upload_headers: z.record(z.string(), z.string()),
        max_bytes: z.number().positive(),
      }), request, { filename: 'capture.' + mime.split('/')[1], content_type: mime, size_bytes: blob.size, multipart: false });
      await remember(slot.asset_id);
      check(blob.size <= slot.max_bytes);
      const headers = new Headers();
      for (const [name, value] of Object.entries(slot.upload_headers)) {
        check(/^(content-type|content-length|x-amz-[\w-]+)$/i.test(name));
        headers.set(name, value);
      }
      try {
        const response = await send(trusted(slot.upload_url, 'upload'), {
          method: 'PUT', body: blob, headers, redirect: 'error', signal: AbortSignal.timeout(90_000),
        });
        await response.body?.cancel();
        check(response.ok);
      } catch { throw new ProviderError('unknown'); }
      const done = await call('assets/' + slot.asset_id + '/complete', z.object({
        asset_id: providerId, size_bytes: z.number(), mime_type: z.string(),
      }), request + ':complete', {});
      check(done.asset_id === slot.asset_id && done.size_bytes === blob.size && done.mime_type === mime);
      return done.asset_id;
    },
    async avatar(request: string, kind: Identity['kind'], asset: string) {
      const data = await call('avatars', z.object({
        avatar_group: z.object({ id: providerId }),
        avatar_item: z.object({ id: providerId, default_voice_id: providerId.nullish() }),
      }), request, { type: kind, name: 'Graylum', file: file(asset) });
      return { group: data.avatar_group.id, look: data.avatar_item.id, voice: data.avatar_item.default_voice_id };
    },
    async clone(request: string, audio: string) {
      const result = await call('models/audio/voices', z.object({ voice_id: providerId }), request,
        { mode: 'instant', name: 'Graylum', audio: [file(audio)] });
      return result.voice_id;
    },
    async consent(request: string, group: string) {
      const data = await call('avatars/' + providerId.parse(group) + '/consent',
        z.object({ url: z.string(), avatar_group: z.object({ id: providerId }) }), request, {});
      check(data.avatar_group.id === group);
      return trusted(data.url, 'consent');
    },
    async readiness(identity: Identity) {
      const { group, look, voice, kind } = identity;
      if (kind === 'digital_twin') {
        const g = await call('avatars/' + providerId.parse(group), z.object({
          id: providerId, consent_status: z.string().nullish(), status: state.nullish(),
        }));
        check(g.id === group);
        if (g.consent_status === 'rejected' || g.status === 'failed') return 'failed';
        if (g.consent_status !== 'accepted') return 'consent';
      }
      const l = await call('avatars/looks/' + providerId.parse(look), z.object({
        id: providerId, group_id: providerId, status: state,
      }));
      check(l.id === look && l.group_id === group);
      if (l.status === 'failed') return 'failed';
      if (l.status !== 'completed') return 'processing';
      const v = await call('models/audio/voices/' + providerId.parse(voice), z.object({
        voice_id: providerId, status: z.enum(['PENDING', 'ACTIVE', 'FAILED']),
      }));
      check(v.voice_id === voice);
      return v.status === 'ACTIVE' ? 'ready' : v.status === 'FAILED' ? 'failed' : 'processing';
    },
    async render(request: string, identity: Identity, input: Render) {
      const readiness = await this.readiness(identity);
      if (readiness !== 'ready') throw new Error('AVATAR_NOT_READY');
      check(input.script.trim());
      const result = await call('videos', z.object({ video_id: providerId }), request, {
        type: 'avatar', avatar_id: identity.look, voice_id: identity.voice, script: input.script,
        aspect_ratio: input.ratio, resolution: '1080p', callback_id: request,
        engine: { type: input.quality === 'turbo' ? 'heygen-avatar-6-turbo' : 'heygen-avatar-6' },
      });
      return result.video_id;
    },
    async poll(video: string) {
      const data = await call('videos/' + providerId.parse(video), z.object({
        id: providerId, status: z.enum(['pending', 'processing', 'completed', 'failed']),
        video_url: z.string().nullish(), duration: z.number().positive().nullish(),
      }));
      check(data.id === video);
      if (data.status !== 'completed') return { status: data.status };
      check(data.video_url && data.duration);
      return { status: data.status, seconds: Math.ceil(data.duration), url: trusted(data.video_url, 'video') };
    },
    async remove(resource: 'videos' | 'avatars' | 'models/audio/voices' | 'assets', id: string) {
      try {
        const url = 'https://api.heygen.com/v3/' + resource + '/' + providerId.parse(id);
        const response = await send(url, { method: 'DELETE', headers: { 'x-api-key': key },
          redirect: 'error', signal: AbortSignal.timeout(15_000) });
        await response.body?.cancel();
        check(response.ok || response.status === 404);
      } catch { throw new ProviderError('unknown'); }
    },
  };
}
export type Heygen = ReturnType<typeof heygen>;
