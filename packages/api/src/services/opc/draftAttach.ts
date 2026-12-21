/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { ACCOUNT_PLATFORMS, addBrandAccount } from '../publishMonitor/accounts';
import { PublishMonitorError } from '../publishMonitor/foundation';

/*
 * TOPIC-MULTI (Owner 2026-12-21, g-graylum#1341, "加「归到账号」"): a positioning finalized before 定稿 named an account stays under
 * 待归类. 归到账号 adds an account on the chosen platform to that positioning's own business — the same database function 定稿 and
 * the data review use (publish_monitor_account_add: own business, a confirmed positioning, one account per platform, replay), so
 * no new table or function. The key is fixed per positioning and platform, so a lost answer is replayed, never a second account.
 */
export const draftAttachInput = z.object({ draftId: z.string().uuid(), platform: z.enum(ACCOUNT_PLATFORMS) }).strict();

type Draft = { draftId?: string; businessId?: string; state?: string; conversationDeleted?: boolean };

export const attachAccountKey = (platform: string, draftId: string) => `${platform}-${draftId.replace(/-/g, '').slice(0, 8)}`;

export type DraftAttachReads = {
  list: () => Promise<unknown>;
  /** The library: each business's current confirmed version (`sourceVersionId`). */
  library: () => Promise<unknown>;
  /** The draft's own read: its formal version is `report.id`. */
  read: (draftId: string) => Promise<unknown>;
};

export async function attachDraftAccount(reads: DraftAttachReads, admin: Pick<SupabaseClient, 'rpc'>, profileId: string,
  raw: z.input<typeof draftAttachInput>) {
  const input = draftAttachInput.parse(raw);
  const drafts = ((await reads.list()) as { drafts?: Draft[] } | null)?.drafts ?? [];
  const draft = drafts.find(entry => entry.draftId === input.draftId);
  // Only the user's own finalized positioning, its conversation still there; the database checks the business again.
  if (!draft?.businessId || draft.state !== 'published' || draft.conversationDeleted)
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'OPC_DRAFT_NOT_ATTACHABLE' });
  // The account takes the business's current confirmed positioning (publish_monitor_account_add): only when that is this
  // positioning's own formal version, else an older one would be filed under a newer one (review of #2208).
  const [library, own] = await Promise.all([reads.library(), reads.read(input.draftId)]);
  const current = ((library as { businesses?: { businessId?: string; sourceVersionId?: string | null }[] } | null)?.businesses ?? [])
    .find(business => business.businessId === draft.businessId)?.sourceVersionId;
  const formal = (own as { report?: { id?: string | null } | null } | null)?.report?.id;
  if (!current || current !== formal) throw new TRPCError({ code: 'CONFLICT', message: 'OPC_DRAFT_NOT_CURRENT' });
  try {
    return await addBrandAccount(admin, profileId, { businessId: draft.businessId, platform: input.platform,
      account: attachAccountKey(input.platform, input.draftId) });
  } catch (cause) {
    if (cause instanceof PublishMonitorError) throw new TRPCError({ code: 'CONFLICT', message: cause.code, cause });
    throw cause;
  }
}
