/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { GrowthRefused, positionPreview, positionReceipt, positionWrite } from '../growth/store';
import { readWorkspaceV3Access } from '../workspaceV3/access';

// The proposal is the server's R14 proposal. Keep the review reservation and its deterministic decision id.
export function reviewPosition(admin: SupabaseClient, actor: string, draftId: string,
  proposal: { positionBusinessId?: string; revisionId: string; diffHash: string; decision?: string | null }) {
  const businessId = proposal.positionBusinessId;
  if (!businessId) return null;
  const change = { action: 'review' as const, draftId, revisionId: proposal.revisionId, diffHash: proposal.diffHash };
  // The review is already paid. Keep the workspace and actor boundary even when new work is off.
  async function checked<T>(action: () => Promise<T>) {
    if (!(await readWorkspaceV3Access(admin, actor)).enabled) throw new Error('FUSION_REVIEW_DISABLED');
    try { return await action(); }
    catch (error) {
      if (!(error instanceof GrowthRefused)) throw error;
      if (error.revisionRefusal) throw new Error(error.revisionRefusal);
      // A changed set of accounts invalidates the impact preview, never the paid revision.
      if (error.code === 'GROWTH_VERSION_CONFLICT') throw new Error('FUSION_ADOPTION_STALE');
      throw new Error('FUSION_REVIEW_UNAVAILABLE');
    }
  }
  return {
    async preview() {
      const view = await checked(() => positionPreview(admin, actor, { businessId, change }));
      if (!view.previewHash || !view.affected) throw new Error('FUSION_REVIEW_UNAVAILABLE');
      return { hash: view.previewHash, goals: view.goals.length, drafts: view.drafts.length,
        accounts: view.accounts.map(ac => ({ name: ac.name, platform: ac.platform,
          follow: view.affected!.some(x => x.accountId === ac.id && x.apply) })) };
    },
    async apply(requestId: string, previewHash: string) {
      // Under the lock the database replays a receipt first, otherwise revalidates this preview.
      return (await checked(() => positionWrite(admin, actor, { businessId, requestId, previewHash, change }))).brandId;
    },
    async receipt(requestId: string) {
      return (await checked(() => positionReceipt(admin, actor, { businessId, requestId })))?.brandId;
    },
  };
}
