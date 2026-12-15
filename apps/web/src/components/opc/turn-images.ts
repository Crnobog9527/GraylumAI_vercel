'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useCallback, useRef } from 'react';
import { useChatImages, useImageDrop } from './composer-image';
import { forgetHandoffImages, keepHandoffImages, readHandoffImages } from '@/lib/chat-image-handoff';
import type { ChatImage } from '@/lib/chat-image';
import { useChatPhotos } from '@/lib/use-chat-photos';

/*
 * Owner 2026-12-15 ("对话的编辑框全站应该调用的是同一个功能组件"): the images of a conversation page whose sent message is retained in
 * browser storage before any network call (the positioning coach, mentor-turn.ts; the topic discussion, its pending operation), so a
 * reload can finish it. That storage cannot hold ten images: the retained request keeps only how many it has, and the images wait in
 * this browser's IndexedDB (chat-image-handoff.ts, under "<prefix>:<request id>") until the request is over. A reload that cannot find
 * them sends nothing: the words go back to the box with TURN_IMAGES_LOST.
 */
export const TURN_IMAGES_LOST = '这条消息的图片没能在这台浏览器保留，没有发送，也没有扣费。文字已放回输入框，请重新添加图片后再发送。';
const KEEP_FAILED = '图片没能暂存到这台浏览器，这条消息没有发送。请移除图片后发送，或稍后再试。';

/** A retained request that may carry images: `images` only in memory, `imageCount` also in storage. */
export type ImageRequest = { requestId: string; images?: string[]; imageCount?: number };

/** The request as kept in browser storage: without its images (they are in IndexedDB). */
export function withoutImages<T extends ImageRequest>(request: T): T {
  const rest = { ...request };
  delete rest.images;
  return rest;
}

/** The request as the server takes it: `imageCount` stays in this browser (the server's request schemas are strict). */
export function turnRequestBody<T extends ImageRequest>(request: T): Omit<T, 'imageCount'> {
  const body = { ...request };
  delete body.imageCount;
  return body;
}

/** The request with its images again, as `read` finds them; null when a request that had images cannot have them back. */
export async function withKeptImages<T extends ImageRequest>(request: T, key: string, read: (key: string) => Promise<ChatImage[]>)
  : Promise<T | null> {
  if (!request.imageCount || request.images?.length === request.imageCount) return request;
  try {
    const kept = await read(key);
    if (kept.length === request.imageCount) return { ...request, images: kept.map(image => image.url) };
  } catch { /* Unreadable: the message is not sent without them. */ }
  return null;
}

/** The box's images, the drop area, and the chat photos of the stored messages (`userTexts`), read again when `refresh` changes: pass the
 * number of finished turns, not of all turns (a running one is listed before its photos are uploaded; review on #2177). */
export function useTurnImages(prefix: 'mentor' | 'topic', sessionId: string | undefined, userTexts: ReadonlyArray<string | null | undefined>,
  refresh: unknown) {
  const images = useChatImages(), drop = useImageDrop(images);
  const photos = useChatPhotos(sessionId, userTexts, refresh);
  const sent = useRef(new Map<string, ChatImage[]>());
  const { set, refuse, restore: putBack } = images;
  const key = useCallback((requestId: string) => prefix + ':' + requestId, [prefix]);
  /** The box's images on a typed request, kept for a reload first; null when they cannot be kept (nothing is sent). */
  const attach = useCallback(async <T extends ImageRequest>(request: T): Promise<T | null> => {
    const list = images.images;
    if (!list.length) return request;
    try { await keepHandoffImages(key(request.requestId), list); } catch { refuse(KEEP_FAILED); return null; }
    sent.current.set(request.requestId, [...list]); set([]);
    return { ...request, images: list.map(image => image.url), imageCount: list.length };
  }, [images.images, key, set, refuse]);
  /** The request is over (stored, or refused for good): its images leave this browser. */
  const forget = useCallback((requestId: string) => {
    sent.current.delete(requestId);
    void forgetHandoffImages(key(requestId)).catch(() => undefined);
  }, [key]);
  /** Not stored: the images go back to the box with the words. */
  const restore = useCallback(async (request: ImageRequest) => {
    if (!request.imageCount) return;
    const list = sent.current.get(request.requestId) ?? await readHandoffImages(key(request.requestId)).catch(() => []);
    if (list.length) putBack(list);
    forget(request.requestId);
  }, [key, putBack, forget]);
  const resolve = useCallback(<T extends ImageRequest>(request: T) => withKeptImages(request, key(request.requestId), readHandoffImages),
    [key]);
  return { images, drop, attach, forget, restore, resolve,
    /** The chat photos of a stored turn, by its id (a number, or the positioning page's `turn:<id>`). */
    photosOf: (turn: string | number) => {
      const id = typeof turn === 'number' ? turn : turn.startsWith('turn:') ? Number(turn.slice(5)) : NaN;
      return Number.isSafeInteger(id) ? photos.get(id) : undefined;
    } };
}
