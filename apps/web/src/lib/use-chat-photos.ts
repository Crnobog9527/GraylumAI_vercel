'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useEffect, useMemo } from 'react';
import { trpc } from '@/trpc/client';
import { PHOTO_MARK, photosOfTurns } from './chat-photos';

/**
 * Chat photos of one conversation (Owner 2026-11-13), the same for every conversation page (Owner 2026-12-15: one message box, one
 * behaviour): read only when a user message carries the photo mark, and read again when `refresh` changes (a new reply: its photos
 * were kept). The addresses of each turn's photos, by turn id.
 */
export function useChatPhotos(sessionId: string | undefined, userTexts: ReadonlyArray<string | null | undefined>, refresh: unknown) {
  const marked = Boolean(sessionId) && userTexts.some(text => text?.startsWith(PHOTO_MARK));
  const photos = trpc.chatPhotos.list.useQuery({ sessionId: sessionId ?? '' }, { enabled: marked, staleTime: 30_000, retry: 1 });
  const byTurn = useMemo(() => photosOfTurns(photos.data ?? []), [photos.data]);
  const refetch = photos.refetch;
  useEffect(() => { if (marked) void refetch(); }, [marked, refresh, refetch]);
  return byTurn;
}
