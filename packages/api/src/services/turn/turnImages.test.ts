/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { imageStopCode, turnImages, turnPhotos } from './turnImages';
import { opcTopicTurn } from '../../shared/opcRequests';
import { CHAT_MAX_IMAGES, JPEG_DATA_URL_PREFIX } from './provider/imageInput';
import { syntheticJpeg } from '../__tests__/fixtures/syntheticJpeg';

const url = (width: number, height: number) => JPEG_DATA_URL_PREFIX + syntheticJpeg(width, height).toString('base64');
const ACTOR = '11111111-1111-4111-8111-111111111111', SESSION = '22222222-2222-4222-8222-222222222222';

describe('turn images: one way for every conversation turn (Owner 2026-12-15)', () => {
  it('no images, checked images, or a refusal before anything is read', () => {
    expect(turnImages(undefined)).toBeNull();
    expect(turnImages([])).toBe('invalid');
    expect(turnImages(['data:image/png;base64,AAAA'])).toBe('invalid');
    expect(turnImages(Array(CHAT_MAX_IMAGES + 1).fill(url(800, 600)))).toBe('invalid');
    const two = turnImages([url(800, 600), url(1170, 2048)]);
    if (!two || two === 'invalid') throw new Error('expected images');
    expect(two.images).toHaveLength(2);
    expect(two.bytes).toBe(url(800, 600).length + url(1170, 2048).length);
    expect(two.mark('看图')).toBe('[截图×2] 看图');
  });

  it('fit only a route that admits images, within its allowance', () => {
    const images = turnImages([url(800, 600), url(1170, 2048)]);
    if (!images || images === 'invalid') throw new Error('expected images');
    expect(images.fits(undefined)).toBe(false);
    expect(images.fits({ maxDataUrlBytes: 819_223, maxEdge: 2048 })).toBe(true);
    expect(images.fits({ maxDataUrlBytes: 819_223, maxEdge: 1568 })).toBe(false);
    expect(images.fits({ maxDataUrlBytes: 10, maxEdge: 2048 })).toBe(false);
  });

  it('join the current user message, after its text', () => {
    const images = turnImages([url(800, 600)]);
    if (!images || images === 'invalid') throw new Error('expected images');
    const out = images.attach([{ role: 'user', content: '[截图] 看图' }]) as Array<{ content: unknown }>;
    expect(out[0]!.content).toEqual([{ type: 'input_text', text: '[截图] 看图' }, { type: 'input_image', image: url(800, 600) }]);
  });

  it('turn a pause for credits into a refunded end only when the turn has images', () => {
    const images = turnImages([url(800, 600)]) as Exclude<ReturnType<typeof turnImages>, 'invalid'>;
    expect(imageStopCode(images, 'TURN_PAUSED_FOR_CREDITS')).toBe('TURN_IMAGE_CREDITS_LOW');
    expect(imageStopCode(null, 'TURN_PAUSED_FOR_CREDITS')).toBe('TURN_PAUSED_FOR_CREDITS');
    expect(imageStopCode(images, 'TURN_FAILED')).toBe('TURN_FAILED');
  });

  it('keep the photos with a kept message, and take them back otherwise', async () => {
    const upload = vi.fn(async (path: string) => ({ data: { path }, error: null }));
    const remove = vi.fn(async (paths: string[]) => ({ data: paths.map(name => ({ name })), error: null }));
    const admin = { fileStorage: { from: () => ({ upload, remove }) } } as unknown as SupabaseClient;
    const images = turnImages([url(800, 600), url(1170, 2048)]) as Exclude<ReturnType<typeof turnImages>, 'invalid'>;
    await turnPhotos(images, { admin, actorId: ACTOR, sessionId: SESSION, turnId: 7 }).settle(true);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(remove).not.toHaveBeenCalled();
    await turnPhotos(images, { admin, actorId: ACTOR, sessionId: SESSION, turnId: 8 }).settle(false);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove.mock.calls[0]![0]).toHaveLength(2);
    const none = turnPhotos(null, { admin, actorId: ACTOR, sessionId: SESSION, turnId: 9 });
    expect(none.pending).toBeNull();
    await none.settle(false);
    expect(upload).toHaveBeenCalledTimes(4);
  });

  it('the topic discussion request takes the same images field', () => {
    const base = { draftId: SESSION, requestId: ACTOR, input: '看图' };
    expect(opcTopicTurn.safeParse({ ...base, images: [url(800, 600)] }).success).toBe(true);
    expect(opcTopicTurn.safeParse({ ...base, images: Array(CHAT_MAX_IMAGES + 1).fill('x') }).success).toBe(false);
    expect(opcTopicTurn.safeParse({ ...base, imageCount: 1 }).success).toBe(false);
  });
});
