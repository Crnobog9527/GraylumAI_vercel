/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { inferRouterInputs } from '@trpc/server';
import type { AppRouter } from '@repo/api/src/root';
import type { TurnView } from '@repo/api/src/services/turn/view';

export type GoalView = inferRouterInputs<AppRouter>['runtime']['goalConversation'];

export class AccessLost extends Error {}

export const PAGE = 50;

export function mergePages(saved: TurnView, page: TurnView): TurnView {
  const messages = new Map(saved.messages.map(m => [m.seq, m]));
  const calls = new Map(saved.calls.map(c => [c.turnId + '/' + c.seq, c]));
  for (const m of page.messages) messages.set(m.seq, m);
  for (const c of page.calls) calls.set(c.turnId + '/' + c.seq, c);
  return { ...page, messages: [...messages.values()].sort((a, b) => a.seq - b.seq),
    calls: [...calls.values()].sort((a, b) => a.turnId - b.turnId || a.seq - b.seq) };
}

export async function readPage(sessionId: string, goal: GoalView, cursor?: { beforeSeq: number } | { afterSeq: number }) {
  const params = new URLSearchParams({ sessionId, goal: JSON.stringify(goal) });
  if (cursor) for (const [name, value] of Object.entries(cursor)) params.set(name, String(value));
  const result = await fetch('/api/turn?' + params, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
  if ([401, 403, 404].includes(result.status)) throw new AccessLost();
  if (!result.ok) throw new Error('TURN_VIEW_UNAVAILABLE');
  return await result.json() as TurnView;
}

// Do not infer the next cursor by counting messages. Hidden messages leave gaps.
export async function catchUp(sessionId: string, goal: GoalView, saved: TurnView | null) {
  if (!saved?.messages.length) return readPage(sessionId, goal);
  let merged = saved;
  for (;;) {
    const afterSeq = merged.messages.at(-1)!.seq;
    const page = await readPage(sessionId, goal, { afterSeq });
    merged = mergePages(merged, page);
    if (page.messages.length < PAGE) return merged;
    if (merged.messages.at(-1)!.seq <= afterSeq) throw new Error('TURN_VIEW_UNAVAILABLE');
  }
}

// Erasing a source can remove replies and their receipts without changing the global session id.
// Rebuild the visible window from fresh pages only, keeping the latest page's turn state.
export async function readWindow(sessionId: string, goal: GoalView, oldest?: number) {
  let page = await readPage(sessionId, goal);
  let view = page;
  // A new reply can shift the page boundary. Keep the prior range or one latest page
  // after erasure, without pulling the rest of an overlapping page into the window.
  const from = Math.min(oldest ?? Infinity, page.messages[0]?.seq ?? Infinity);
  while (oldest !== undefined && page.messages.length === PAGE && page.messages[0]!.seq > oldest) {
    const beforeSeq = page.messages[0]!.seq;
    page = await readPage(sessionId, goal, { beforeSeq });
    if (page.messages.some(m => m.seq >= beforeSeq)) throw new Error('TURN_VIEW_UNAVAILABLE');
    view = mergePages(page, view);
  }
  if (view.messages.length && view.messages[0]!.seq < from) {
    const messages = view.messages.filter(m => m.seq >= from);
    const turns = new Set(messages.map(m => m.turnId));
    return { view: { ...view, messages, calls: view.calls.filter(c => turns.has(c.turnId)) }, older: true };
  }
  return { view, older: page.messages.length === PAGE };
}
