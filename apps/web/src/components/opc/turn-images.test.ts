/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import { withKeptImages, withoutImages } from './turn-images';
import type { ChatImage } from '@/lib/chat-image';

const image = (url: string) => ({ id: url, url }) as unknown as ChatImage;

describe('a retained request with images (positioning coach, topic discussion)', () => {
  it('is kept in browser storage without the images, with how many it has', () => {
    const request = { requestId: 'r1', input: '看图', images: ['data:a', 'data:b'], imageCount: 2 };
    expect(withoutImages(request)).toEqual({ requestId: 'r1', input: '看图', imageCount: 2 });
    expect(request.images).toHaveLength(2);
  });

  it('gets its images back after a reload, or is not sent at all', async () => {
    const stored = { requestId: 'r1', input: '看图', imageCount: 2 };
    const read = vi.fn(async () => [image('data:a'), image('data:b')]);
    expect(await withKeptImages(stored, 'mentor:r1', read)).toEqual({ ...stored, images: ['data:a', 'data:b'] });
    expect(read).toHaveBeenCalledWith('mentor:r1');
    // One image missing, or the store unreadable: never sent without them.
    expect(await withKeptImages(stored, 'mentor:r1', async () => [image('data:a')])).toBeNull();
    expect(await withKeptImages(stored, 'mentor:r1', async () => { throw new Error('blocked'); })).toBeNull();
  });

  it('without images, or with them still in memory, is sent as it is', async () => {
    const read = vi.fn(async () => []);
    const plain = { requestId: 'r2', input: '你好' };
    expect(await withKeptImages(plain, 'topic:r2', read)).toBe(plain);
    const fresh = { requestId: 'r3', input: '看图', images: ['data:a'], imageCount: 1 };
    expect(await withKeptImages(fresh, 'topic:r3', read)).toBe(fresh);
    expect(read).not.toHaveBeenCalled();
  });
});
