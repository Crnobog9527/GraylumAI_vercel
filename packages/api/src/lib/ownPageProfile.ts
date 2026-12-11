/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';

export const PAGE_PROFILE_COLUMNS = 'id, email, nickname, avatar_url, role, credits, membership_level, status, created_at, reply_language';

// This client must be the verified user's RLS client. Phone is needed for bootstrap identity sync,
// but is excluded from the public getUserProfile projection below.
export function readOwnPageProfile(client: SupabaseClient, actorId: string, picker = false) {
  const table = client.from('profiles');
  if (picker) return table.select(`${PAGE_PROFILE_COLUMNS}, phone, is_deleted`).eq('id', actorId).single();
  return table.select(`${PAGE_PROFILE_COLUMNS}, phone`).eq('id', actorId).single();
}
export type OwnPageProfile = NonNullable<Awaited<ReturnType<typeof readOwnPageProfile>>['data']>;

export function visiblePageProfile(row: OwnPageProfile) {
  const { id, email, nickname, avatar_url, role, credits, membership_level, status, created_at, reply_language } = row;
  return { id, email, nickname, avatar_url, role, credits, membership_level, status, created_at, reply_language };
}
