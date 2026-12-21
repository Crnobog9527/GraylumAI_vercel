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

/** The positioning whose 第一周选题 conversation the page shows (/app/positioning/<draftId>/topics), or null. */
export function activeTopicsOf(pathname: string | null | undefined): string | null {
  return /^\/app\/positioning\/([^/?#]+)\/topics(?:[/?#]|$)/.exec(pathname ?? '')?.[1] ?? null;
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

/** The most frames the reveal waits for the rail to finish restoring its scroll position (about a second). */
const SETTLE_FRAMES = 60;

/**
 * Once per draft shown: opens the groups holding it, then scrolls its marked row into view. `ready` must hold only once the lists
 * have loaded and the rail restored its saved open groups (else the restore would fold the group again, review of #2101);
 * the scroll waits until `scrollSettled()` says the rail's own scroll restore is done, so that restore does not move it away.
 */
export function useRevealActiveDraft({ draftId, groups, ready, scrollSettled, historyRef, setGroupOpen }: {
  draftId: string | null; groups: readonly string[]; ready: boolean; scrollSettled: () => boolean;
  historyRef: RefObject<HTMLElement | null>; setGroupOpen: Dispatch<SetStateAction<Record<string, boolean>>>;
}) {
  const settled = useRef(scrollSettled);
  settled.current = scrollSettled;
  const revealed = useRef<string | null>(null);
  const key = groups.join('|');
  useEffect(() => {
    if (!draftId || !ready || !key || revealed.current === draftId) return;
    revealed.current = draftId;
    setGroupOpen(current => key.split('|').every(group => current[group] !== false) ? current
      : { ...current, ...Object.fromEntries(key.split('|').map(group => [group, true])) });
    let frame = 0, waited = 0;
    const scroll = () => {
      if (!settled.current() && waited++ < SETTLE_FRAMES) { frame = requestAnimationFrame(scroll); return; }
      historyRef.current?.querySelector('[data-active-draft]')?.scrollIntoView({ block: 'nearest' });
    };
    frame = requestAnimationFrame(scroll);
    return () => cancelAnimationFrame(frame);
  }, [draftId, ready, key, historyRef, setGroupOpen]);
}
