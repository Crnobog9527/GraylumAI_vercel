/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react';

/*
 * POSITIONING-FIX (Owner 2026-12-07): after starting a new positioning, "待归类" held many rows named alike and nothing said which
 * one was open. The rail marks the positioning conversation on screen, opens the groups that hold it and scrolls it into view.
 */

/** The positioning draft the page shows (/app/positioning/<draftId>, its topics included), or null. */
export function activeDraftOf(pathname: string | null | undefined): string | null {
  return /^\/app\/positioning\/([^/?#]+)(?:\/|$)/.exec(pathname ?? '')?.[1] ?? null;
}

/** The rail groups to open so the draft's row shows: "待归类", or the platform and account whose strategy it is. */
export function groupsHolding(draftId: string, unassigned: readonly { draftId: string }[],
  platforms: ReadonlyMap<string, readonly { projectId: string; strategyDraftId?: string | null }[]>): string[] {
  if (unassigned.some(draft => draft.draftId === draftId)) return ['unassigned'];
  for (const [platform, accounts] of platforms) {
    const account = accounts.find(candidate => candidate.strategyDraftId === draftId);
    if (account) return ['platform:' + platform, 'account:' + account.projectId];
  }
  return [];
}

/**
 * Once per draft shown, when the lists have loaded: opens the groups holding it, then scrolls its marked row into view (after the
 * rail restored its saved scroll position, two frames, so the restore does not move it away again).
 */
export function useRevealActiveDraft({ draftId, groups, ready, historyRef, setGroupOpen }: {
  draftId: string | null; groups: readonly string[]; ready: boolean; historyRef: RefObject<HTMLElement | null>;
  setGroupOpen: Dispatch<SetStateAction<Record<string, boolean>>>;
}) {
  const revealed = useRef<string | null>(null);
  const key = groups.join('|');
  useEffect(() => {
    if (!draftId || !ready || !key || revealed.current === draftId) return;
    revealed.current = draftId;
    setGroupOpen(current => key.split('|').every(group => current[group] !== false) ? current
      : { ...current, ...Object.fromEntries(key.split('|').map(group => [group, true])) });
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => {
      historyRef.current?.querySelector('[data-active-draft]')?.scrollIntoView({ block: 'nearest' });
    }); }); });
    return () => cancelAnimationFrame(frame);
  }, [draftId, ready, key, historyRef, setGroupOpen]);
}
