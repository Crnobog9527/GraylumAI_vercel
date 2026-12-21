/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { DraftsRead } from './confirmed-positioning';

/*
 * POSITIONING-FIX (Owner 2026-12-07): with every positioning of an account deleted, the rail and the library still listed the
 * platform and the account (no way to remove or edit them), and the library's "返回当前工作" led to the deleted positioning.
 * Deleting a positioning's conversation withdraws its source (the draft is revoked, read-only) but leaves the account row
 * (opc_accounts) as it was; the library reads every account row. An account is shown only while something lives under it.
 */
type AccountContent = {
  sourceVersionId?: string | null; strategyDraftId?: string | null; pendingStrategyDraftId?: string | null;
  items: readonly object[];
};

/** A readable positioning, a strategy in progress, or work that is not deleted (archived work counts: the archive lists it). */
export const accountHasContent = (account: AccountContent) => Boolean(account.sourceVersionId || account.strategyDraftId
  || account.pendingStrategyDraftId || account.items.some(item => !(item as { deleted?: boolean }).deleted));

/** The drafts whose conversation was deleted (read-only): an account bound to one has no positioning left. */
export function deletedDraftIds(drafts: DraftsRead): Set<string> {
  const list = drafts.isPending || drafts.error ? null
    : (drafts.data as { drafts?: { draftId?: string; conversationDeleted?: boolean }[] } | undefined)?.drafts;
  return new Set(Array.isArray(list) ? list.filter(draft => draft.conversationDeleted && draft.draftId).map(draft => draft.draftId!) : []);
}

const POSITIONING_TARGET = /^\/app\/positioning\/([0-9a-f-]{36})(?:[/?#]|$)/i;

/**
 * The "返回当前工作" target, unless it is a positioning the user no longer has (deleted, or its conversation deleted): then null.
 * While the list is unknown the target stands (nothing is dropped on a guess).
 */
export function liveWorkReturn(target: string, drafts: DraftsRead): string | null {
  const draftId = POSITIONING_TARGET.exec(target)?.[1];
  if (!draftId || drafts.isPending || drafts.error) return target;
  const list = (drafts.data as { drafts?: { draftId?: string; conversationDeleted?: boolean }[] } | undefined)?.drafts;
  if (!Array.isArray(list)) return target;
  return list.some(draft => draft.draftId === draftId && !draft.conversationDeleted) ? target : null;
}
