/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { jpegFromDataUrl, keepTurnPhotos, removeTurnPhotos } from '../chatPhotos/photos';
import { swallow } from '../../lib/swallow';
import { chatImages, imageMark, withImages, type ChatImage } from './chatImage';
import type { ImageInputPolicy } from './provider/imageInput';

/*
 * Owner 2026-12-15 ("对话的编辑框全站应该调用的是同一个功能组件"): one way for every conversation turn to take the images of its message,
 * so free chat (chat.ts), the positioning coach (mentor.ts) and the topic discussion (topic.ts) treat them the same. The rules are
 * PUBLISH-MONITOR B2's (chatImage.ts): up to CHAT_MAX_IMAGES checked JPEGs, quoted as prompt tokens on a route that reads images,
 * sent with this message only, kept with it as chat photos (Owner 2026-11-13) and written nowhere else. A turn with images never
 * pauses for credits: a resume could not send them again, so it ends refunded (TURN_IMAGE_CREDITS_LOW).
 */
export type TurnImages = {
  images: ChatImage[];
  /** The data URLs' bytes, outside the text budget: every byte check of the request adds them back. */
  bytes: number;
  /** The saved and sent text of the user's message: "[截图×n] " before the words. */
  mark: (text: string) => string;
  /** Within the route's own allowance (the quote's imageInput); false refuses the turn with TURN_IMAGE_INVALID. */
  fits: (allowance: ImageInputPolicy | undefined) => boolean;
  /** The SDK's incoming items with the images after the current user message's text. */
  attach: <T>(incoming: T[]) => T[];
};

/** null: no images; 'invalid': refused before anything is read or frozen. */
export function turnImages(urls: readonly string[] | undefined): TurnImages | null | 'invalid' {
  if (urls === undefined) return null;
  const images = chatImages(urls);
  if (!images) return 'invalid';
  return {
    images, bytes: images.reduce((sum, image) => sum + image.dataUrlBytes, 0),
    mark: text => imageMark(images.length) + text,
    fits: allowance => Boolean(allowance) && images.every(image => image.dataUrlBytes <= allowance!.maxDataUrlBytes
      && image.width <= allowance!.maxEdge && image.height <= allowance!.maxEdge),
    attach: incoming => withImages(incoming, images.map(image => image.url)),
  };
}

/** A pause for credits with images ends the turn refunded instead (it could not be resumed with them). */
export const imageStopCode = (images: TurnImages | null, code: string) =>
  images && code === 'TURN_PAUSED_FOR_CREDITS' ? 'TURN_IMAGE_CREDITS_LOW' : code;

/**
 * The photos of one opened turn, uploaded while the model answers. `settle(true)` when the user's message was kept (the page reads
 * the photos again on the result, so they are uploaded first); `settle(false)` takes them back. Never throws.
 */
export function turnPhotos(images: TurnImages | null, at: { admin: SupabaseClient; actorId: string; sessionId: string; turnId: number }) {
  const photos = images ? keepTurnPhotos({ client: at.admin, profileId: at.actorId, sessionId: at.sessionId, turnId: at.turnId,
    photos: images.images.flatMap(image => jpegFromDataUrl(image.url) ?? []) }) : null;
  return {
    /** The upload under way (null without images): a tool that reads the photos waits for it. */
    pending: photos,
    settle: async (kept: boolean) => {
      if (!photos) return;
      await swallow('chat_photo_settle_failed', photos.then(list => kept ? undefined : removeTurnPhotos(at.admin, list)), undefined,
        { category: 'api' });
    },
  };
}
