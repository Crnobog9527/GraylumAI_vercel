/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { afterEach, expect, it, vi } from 'vitest';
import { createThumbnailCache, loadThumbnail } from './thumbnail-queue';

const busy = { data: { code: 'TOO_MANY_REQUESTS' } };
afterEach(() => { vi.useRealTimers(); });

it('limits a whole page of 50 and skips a picker closed before its slot opens', async () => {
  let active = 0, peak = 0;
  const started: number[] = [];
  let open = true;
  const page = Array.from({ length: 50 }, (_, i) => loadThumbnail(async () => {
    started.push(i);
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    return i;
  }, () => true));
  const stale = vi.fn();
  const other = loadThumbnail(stale, () => open);
  open = false;
  expect(await Promise.all(page)).toEqual(Array.from({ length: 50 }, (_, i) => i));
  await other;
  expect(peak).toBe(4);
  expect(started).toEqual(page.map((_, i) => i));
  expect(stale).not.toHaveBeenCalled();
});

it('bounds retries, never retries revoked access and stops after unmount', async () => {
  vi.useFakeTimers();
  const read = vi.fn().mockRejectedValue(busy);
  const refused = vi.fn().mockRejectedValue({ data: { code: 'FORBIDDEN' } });
  const closed = vi.fn().mockRejectedValue(busy);
  let open = true;
  const pending = Promise.allSettled([loadThumbnail(read, () => true), loadThumbnail(refused, () => true),
    loadThumbnail(closed, () => open)]);
  await vi.advanceTimersByTimeAsync(100);
  open = false;
  expect(read).toHaveBeenCalledTimes(1);
  await vi.runAllTimersAsync();
  expect((await pending).map(r => r.status)).toEqual(['rejected', 'rejected', 'fulfilled']);
  expect(read).toHaveBeenCalledTimes(3);
  expect(refused).toHaveBeenCalledTimes(1);
  expect(closed).toHaveBeenCalledTimes(1);
});

it('shares pending and loaded thumbnails only within the current picker and revision', async () => {
  const cache = createThumbnailCache();
  const read = vi.fn(async () => ({ jpeg: 'YQ==' }));
  const hit = () => cache.get('image:1:0', read);
  const first = hit();
  expect(hit()).toBe(first);
  expect(await first).toBe('data:image/jpeg;base64,YQ==');
  expect(hit()).toBe(first);
  expect(read).toHaveBeenCalledTimes(1);
  await cache.get('image:1:1', read);
  await createThumbnailCache().get('image:1:0', read);
  cache.clear();
  await hit();
  expect(read).toHaveBeenCalledTimes(4);
});

it('discards failed and malformed reads, permits a decode retry and bounds memory', async () => {
  const cache = createThumbnailCache();
  const read = vi.fn().mockRejectedValueOnce(busy).mockResolvedValueOnce({ url: 'invalid' })
    .mockResolvedValueOnce({ jpeg: '!' }).mockResolvedValue({ jpeg: 'YQ==' });
  const get = (key = 'first') => cache.get(key, read);
  await expect(get()).rejects.toEqual(busy);
  await expect(get()).rejects.toThrow('LIBRARY_STORAGE_UNAVAILABLE');
  await expect(get()).rejects.toThrow('LIBRARY_STORAGE_UNAVAILABLE');
  await get();
  cache.forget('first');
  await get();
  for (let i = 1; i <= 100; i++) await get(String(i));
  await get('100');
  expect(read).toHaveBeenCalledTimes(105);
  await get();
  expect(read).toHaveBeenCalledTimes(106);
});
