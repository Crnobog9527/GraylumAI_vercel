/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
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

/** Never throws and never returns the setting itself: the list of users stays on the server. */
export async function readWorkspaceV3Access(admin: SupabaseClient, userId: string): Promise<{ enabled: boolean }> {
  try {
    const { data, error } = await readSettingRow(admin, WORKSPACE_V3_KEY);
    return { enabled: !error && workspaceV3Allows(data?.value, userId) };
  } catch { return { enabled: false }; }
}
