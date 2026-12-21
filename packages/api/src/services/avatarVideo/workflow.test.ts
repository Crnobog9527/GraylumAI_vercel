/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createHmac } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { heygen, type Identity } from './heygen';
import { simulate } from './simulation';
import { createVideoErasureAdapter, media } from './storage';
import { collect, train, verifiedVideo } from './workflow';

const owner = crypto.randomUUID();
const job = crypto.randomUUID();
const identity: Identity = { look: 'look', voice: 'voice', group: 'group', kind: 'digital_twin' };
const render = { quality: 'turbo', ratio: '9:16', script: '这是测试' } as const;
const response = (data: unknown) => Response.json({ data });

it('runs both training branches and qualities with no network and no real charge', async () => {
  const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network'));
  try {
    await expect(simulate({ ...render, kind: 'digital_twin' })).resolves.toEqual({ seconds: 1, credits: 15 });
    await expect(simulate({ ...render, quality: 'standard', kind: 'photo' })).resolves.toEqual({ seconds: 1, credits: 30 });
    expect(spy).not.toHaveBeenCalled();
  } finally { spy.mockRestore(); }
});

it.each(['pending', 'rejected', 'unknown'])('never renders with %s consent', async consent_status => {
  const send = vi.fn(async () => response({ id: 'group', consent_status }));
  await expect(heygen('test', send).render(job, identity, render)).rejects.toThrow('AVATAR_NOT_READY');
  expect(send).toHaveBeenCalledTimes(1);
});

it('uses the look and voice, never the group, and keeps the same key on duplicate concurrent submissions', async () => {
  const writes: RequestInit[] = [];
  const api = heygen('test', async (url, options) => {
    if (String(url).endsWith('/group')) return response({ id: 'group', consent_status: 'accepted' });
    if (String(url).endsWith('/look')) return response({ id: 'look', group_id: 'group', status: 'completed' });
    if (String(url).endsWith('/voice')) return response({ voice_id: 'voice', status: 'ACTIVE' });
    writes.push(options!);
    if (writes.length === 2) return new Response(null, { status: 409 });
    return response({ video_id: 'video' });
  });
  const results = await Promise.allSettled([api.render(job, identity, render), api.render(job, identity, render)]);
  expect(results).toMatchObject([{ status: 'fulfilled', value: 'video' }, { status: 'rejected', reason: { outcome: 'unknown' } }]);
  expect(writes.map(w => new Headers(w.headers).get('idempotency-key'))).toEqual([job, job]);
  expect(JSON.parse(String(writes[0]!.body))).toEqual({ type: 'avatar', avatar_id: 'look', voice_id: 'voice',
    resolution: '1080p', engine: { type: 'heygen-avatar-6-turbo' }, aspect_ratio: '9:16', script: render.script, callback_id: job });
});

it('never retries ambiguous writes or echoes errors, signed URLs or keys', async () => {
  const send = vi.fn(async () => { throw new Error('sensitive'); });
  await expect(heygen('sensitive', send).clone(job, 'audio')).rejects.toMatchObject({ outcome: 'unknown', message: 'AVATAR_PROVIDER_UNKNOWN' });
  expect(send).toHaveBeenCalledTimes(1);
  await expect(heygen('test', async () => new Response(null, { status: 422 })).clone(job, 'audio')).rejects.toMatchObject({ outcome: 'rejected' });
});

it('rejects missing permission and invalid training lengths before saving', async () => {
  const upload = vi.fn();
  const store = media({ fileStorage: { from: () => ({ upload }) } }, owner, job);
  const send = vi.fn();
  for (const [consent, seconds] of [[false, 60], [true, 14], [true, 601]] as const) {
    const recording = new Blob(['video'], { type: 'video/mp4' });
    await expect(train(heygen('test', send), store, job, { consent, seconds, kind: 'digital_twin', recording }, vi.fn()))
      .rejects.toThrow('AVATAR_CAPTURE_INVALID');
  }
  expect(upload).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it('authenticates the exact bytes, including whitespace, and only extracts a video id', () => {
  const raw = Buffer.from(JSON.stringify({ event_type: 'avatar_video.success', event_data: { video_id: 'abc', url: 'https://invalid' } }));
  const sign = createHmac('sha256', 'mock').update(raw).digest('hex');
  expect(verifiedVideo(raw, sign, 'mock')).toBe('abc');
  expect(verifiedVideo(raw, sign, 'wrong')).toBeNull();
  expect(verifiedVideo(Buffer.concat([raw, Buffer.from(' ')]), sign, 'mock')).toBeNull();
  expect(verifiedVideo(raw, '', 'mock')).toBeNull();
});

it('never downloads a foreign result or follows a redirect and does not treat partial storage as success', async () => {
  const upload = vi.fn().mockResolvedValue({ error: true });
  const store = media({ fileStorage: { from: () => ({ upload }) } }, owner, job);
  const send = vi.fn(async () => new Response('0000ftypisom', { headers: { 'content-type': 'video/mp4', 'content-length': '12' } }));
  const api = (video_url: string) => heygen('mock', async () => response({ id: 'v', status: 'completed', duration: 2.8, video_url }));
  await expect(collect(api('https://heygen.com.invalid/file'), 'v', store, send)).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  await expect(collect(api('https://files.heygen.com/file'), 'v', store, send)).rejects.toThrow('AVATAR_TRANSFER_PENDING');
  expect(send).toHaveBeenCalledWith('https://files.heygen.com/file', expect.objectContaining({ redirect: 'error' }));
  expect(upload).toHaveBeenCalledWith(owner + '/' + job + '-result.mp4', expect.any(Blob), expect.objectContaining({ contentType: 'video/mp4' }));
});

it('erases only known files and blocks account deletion until a clean rescan', async () => {
  const list = vi.fn().mockResolvedValueOnce({ data: [{ id: '1', name: job + '-voice.wav' }, { id: '2', name: 'strange' }] })
    .mockResolvedValue({ data: [] });
  const remove = vi.fn().mockResolvedValue({ error: null });
  const adapter = createVideoErasureAdapter({ fileStorage: { from: () => ({ list, remove }) } });
  expect(await adapter.cleanSubject(owner)).toMatchObject({ complete: false, manualReview: 1 });
  expect(remove).toHaveBeenCalledWith([owner + '/' + job + '-voice.wav']);
  expect(await adapter.cleanSubject(owner)).toMatchObject({ complete: true });
});

it('recovers a lost storage acknowledgement only for byte-identical media, without overwriting', async () => {
  const data = new Blob(['same'], { type: 'video/mp4' });
  const upload = vi.fn().mockResolvedValue({ error: new Error('timeout') });
  const info = vi.fn().mockResolvedValue({ data: { size: 4, contentType: 'video/mp4' } });
  const download = vi.fn().mockResolvedValue({ data });
  const store = media({ fileStorage: { from: () => ({ upload, info, download }) } }, owner, job);
  await expect(store.save('result.mp4', data)).resolves.toBe(owner + '/' + job + '-result.mp4');
  const changed = new Blob(['diff'], { type: 'video/mp4' });
  await expect(store.save('result.mp4', changed)).rejects.toThrow('AVATAR_STORE_CONFLICT');
  expect(upload).toHaveBeenCalledTimes(2);
  for (const call of upload.mock.calls) expect(call[2]?.upsert).not.toBe(true);
});
