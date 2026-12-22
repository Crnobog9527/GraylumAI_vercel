/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { ChatDeps } from '../turn/chat';

/** What the user is sending, for the content check. `kind` and the ids are for the log; the words and images never are. */
export type ScreenedContent = { actorId: string; requestId: string; kind: string; text: string; images?: readonly string[] };
/** Never rejects: a check that cannot answer lets the content through (openaiScreen.ts). Another vendor's check fits the same shape. */
export type ContentScreen = (content: ScreenedContent) => Promise<{ blocked: boolean }>;

/**
 * The turn's dependencies with the content check joined to its new-work gate: the check starts now, beside the turn's own reads,
 * and is answered where every turn is refused before it opens, so a refused message is not stored, frozen or charged.
 */
export function withContentScreen(chat: ChatDeps, screen: ContentScreen, content: ScreenedContent): ChatDeps {
  const verdict = screen(content);
  return { ...chat, newWork: { ...chat.newWork, message: async (actorId, read) => {
    const admitted = await chat.newWork.message(actorId, read);
    if (!admitted.ok) return admitted;
    return (await verdict).blocked ? { ok: false, reason: 'content_blocked' } : admitted;
  } } };
}
