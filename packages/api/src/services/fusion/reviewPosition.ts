/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { positionsOn } from '../firstLoopAccess';
import { requireGrowthMember } from '../growth/admission';
import { GrowthRefused, positionPreview, positionWrite } from '../growth/store';
import { readWorkspaceV3Access } from '../workspaceV3/access';

// The proposal is the server's R14 proposal. Keep the review reservation and its deterministic decision id.
export function reviewPosition(admin: SupabaseClient, actor: string, draftId: string,
  proposal: { positionBusinessId?: string; revisionId: string; diffHash: string; decision?: string | null }) {
  const businessId = proposal.positionBusinessId;
  if (!businessId) return null;
  const change = { action: 'review' as const, draftId, revisionId: proposal.revisionId, diffHash: proposal.diffHash };
  return {
    async preview() {
      if (!positionsOn() || !(await readWorkspaceV3Access(admin, actor)).enabled) throw new Error('FUSION_REVIEW_DISABLED');
      await requireGrowthMember(admin, actor);
      const view = await positionPreview(admin, actor, { businessId, change });
      if (!view.previewHash || !view.affected) throw new Error('FUSION_REVIEW_UNAVAILABLE');
      return { hash: view.previewHash, goals: view.goals.length, drafts: view.drafts.length,
        accounts: view.accounts.map(ac => ({ name: ac.name, platform: ac.platform,
          follow: view.affected!.some(x => x.accountId === ac.id && x.apply) })) };
    },
    async apply(requestId: string, previewHash: string) {
      try {
        // Replays after a lost reply use the same operation, including its original preview hash.
        if (!positionsOn() || !(await readWorkspaceV3Access(admin, actor)).enabled) throw new Error('FUSION_REVIEW_DISABLED');
        return (await positionWrite(admin, actor, { businessId, requestId, previewHash, change })).brandId;
      } catch (error) {
        if (error instanceof GrowthRefused && ['GROWTH_VERSION_CONFLICT', 'GROWTH_POSITIONING_REQUIRED', 'GROWTH_NOT_FOUND'].includes(error.code))
          throw new Error('REPORT_REVISION_STALE');
        throw error;
      }
    },
  };
}
