/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { logger } from '../../lib/logger';
import { workspaceV3Rows, workspaceV3Summary } from '../../shared/workspaceV3';

export async function readWorkspaceV3Summary(db: Pick<SupabaseClient, 'rpc'>, actorId: string) {
  const { data, error } = await db.rpc('workspace_v3_summary', { a: actorId });
  const parsed = error ? null : workspaceV3Rows.safeParse(data);
  if (parsed?.success) return workspaceV3Summary(parsed.data);
  // Only the database's error code: messages may carry ids or text.
  logger.error('api', 'workspace_v3_summary_failed', { errorCode: error?.code?.slice(0, 20) ?? null });
  throw new Error('WORKSPACE_V3_UNAVAILABLE');
}
