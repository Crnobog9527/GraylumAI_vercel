/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { ProfileBusiness } from './profile-archive/profile-archive';

type Draft = { draftId: string; state?: string; currentVersion?: number; businessName?: string; conversationDeleted?: boolean };

/** A published positioning can exist before its first account. Never infer ownership from a name or from chat history. */
export function independentDrafts(drafts: readonly Draft[] | undefined, profiles: readonly ProfileBusiness[] | undefined,
  linked: readonly (string | null | undefined)[]) {
  const seen = new Set(linked);
  return (drafts ?? []).flatMap(d => {
    if (seen.has(d.draftId) || d.conversationDeleted || d.state !== 'published') return [];
    const profile = profiles?.find(p => !p.isArchived && p.drafts?.some(item => item.draftId === d.draftId));
    if (!profile) return [];
    seen.add(d.draftId);
    return [{ draftId: d.draftId, name: d.businessName || profile.name || '已确认定位' }];
  });
}
