/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { readSettingRow } from '../turn/settings/pageSettings';

/**
 * WORKSPACE-V3 (unfinished): who may open the new workspace shell. One existing system_settings row, no new table; the row is
 * readable by the service role and administrators only. Taking the row away, or enabled=false, closes the shell for everyone.
 */
export const WORKSPACE_V3_KEY = 'workspace_v3';
export const WORKSPACE_V3_MAX_USERS = 50;

const workspaceV3Setting = z.object({
  version: z.literal(1),
  enabled: z.boolean(),
  userIds: z.array(z.string().uuid()).max(WORKSPACE_V3_MAX_USERS),
}).strict();

/** Only a valid, enabled setting that lists this user opens the shell. Anything else (missing, malformed) is off. */
export function workspaceV3Allows(value: unknown, userId: string): boolean {
  let setting = value;
  if (typeof setting === 'string') {
    try { setting = JSON.parse(setting); } catch { return false; }
  }
  const parsed = workspaceV3Setting.safeParse(setting);
  if (!parsed.success || !parsed.data.enabled) return false;
  const id = userId.toLowerCase();
  return parsed.data.userIds.some(listed => listed.toLowerCase() === id);
}

/** Do not turn a failed lookup into a successful revocation. Keep the row and database errors private. */
export async function readWorkspaceV3Access(admin: Pick<SupabaseClient, 'from'>, userId: string): Promise<{ enabled: boolean }> {
  try {
    const { data, error } = await readSettingRow(admin, WORKSPACE_V3_KEY);
    if (error) throw error;
    return { enabled: workspaceV3Allows(data?.value, userId) };
  } catch {
    throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'WORKSPACE_ACCESS_UNAVAILABLE' });
  }
}
