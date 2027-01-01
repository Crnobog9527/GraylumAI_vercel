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
