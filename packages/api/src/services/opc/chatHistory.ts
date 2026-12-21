/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { stagingRpcFailure } from '../turn/settings/stagingErrors';

const uuid = z.string().uuid();
const rows = z.array(z.object({
  sessionId: uuid, title: z.string(), lastActivityAt: z.string(), accountId: uuid.optional(),
  category: z.enum(['free', 'work', 'topic', 'strategy']), archived: z.boolean(), pinned: z.boolean(), hit: z.boolean(),
}).strict());
export const chatFlag = z.object({sessionId: uuid, flag: z.enum(['archived','pinned']), value: z.boolean()}).strict();

export async function chatHistory(db: SupabaseClient, actor: string, search: string | null) {
  const {data,error} = await db.rpc('opc_chat_history', {p_actor_id: actor, p_search: search});
  if (error) stagingRpcFailure(error);
  return rows.parse(data);
}

export async function changeChatFlag(db: SupabaseClient, actor: string, input: z.infer<typeof chatFlag>) {
  const {data,error} = await db.rpc('opc_chat_flag', {
    p_actor_id: actor, p_session_id: input.sessionId, p_flag: input.flag, p_value: input.value,
  });
  if (error) stagingRpcFailure(error);
  return z.boolean().parse(data);
}
