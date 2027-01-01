/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */

// Share the allowance across all pickers and selected images in this tab.
// A released slot goes directly to the oldest waiter, even during a retry burst.
const waiting: Array<() => void> = [];
let active = 0;

export async function loadThumbnail<T>(read: () => Promise<T>, mounted: () => boolean) {
  if (active < 4) active++;
  else await new Promise<void>(resolve => waiting.push(resolve));
  try {
    for (let attempt = 0; mounted(); attempt++) {
      try {
        return await read();
      } catch (error) {
        const code = (error as { data?: { code?: string } } | null)?.data?.code;
        if (code !== 'TOO_MANY_REQUESTS' || attempt >= 2 || !mounted()) throw error;
        await new Promise(resolve => setTimeout(resolve, 300 * 3 ** attempt));
      }
    }
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

// One editor target, in memory only. Share both pending and completed reads across
// two pages (50 each). Keep the queue responsible for cancellation and retries.
export function createThumbnailCache() {
  const images = new Map<string, Promise<string>>();
  return {
    clear: () => images.clear(),
    forget: (key: string) => images.delete(key),
    get(key: string, read: () => Promise<{ jpeg: string } | { url: string }>) {
      const hit = images.get(key);
      if (hit) return hit;
      const pending = read().then(result => {
        if (!('jpeg' in result) || !result.jpeg || result.jpeg.length >= 200_000 || !/^[A-Za-z0-9+/]+=*$/.test(result.jpeg)) {
          throw new Error('LIBRARY_STORAGE_UNAVAILABLE');
        }
        return 'data:image/jpeg;base64,' + result.jpeg;
      }).catch(error => {
        if (images.get(key) === pending) images.delete(key);
        throw error;
      });
      if (images.size >= 100) images.delete(images.keys().next().value!);
      images.set(key, pending);
      return pending;
    },
  };
}
