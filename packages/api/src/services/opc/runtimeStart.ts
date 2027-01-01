/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { TRPCError } from '@trpc/server';
import type { GoalView } from '../../shared/coachScope';
import { goalAccess } from '../turn/goalCoach';
import { z } from 'zod';
import { legacyWorkScope } from './workSessionScope';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isEmailVerified } from '../../lib/auth';
import { isSqlStagingRefusal } from '../turn/agent/contentSource';
import { StagingAccessError, stagingRpcFailure } from '../turn/settings/stagingErrors';
import { throwIfContentBindingRefused } from './contentBindingError';

const uuid = z.string().uuid();
/** Where a conversation lives: the positioning list, or one work item of a project. */
const startScope = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('positioning_draft'), chatAccount: uuid.optional() }).strict(),
  legacyWorkScope,
]);

/**
 * Opens (or, for the same request id, returns again) the conversation a page sends its turns in (runtime_start). The actor is
 * the verified user; SQL refusals keep their business code and anything else is classified as an operational failure.
 */
export async function runtimeStart(user: SupabaseClient, admin: SupabaseClient, requestId: string, scope: unknown) {
  const auth = await user.auth.getUser();
  if (auth.error || !auth.data.user || !isEmailVerified(auth.data.user)) throw new Error('RUNTIME_AUTH_REQUIRED');
  const parsed = startScope.parse(scope);
  const common = { p_request_id: uuid.parse(requestId), p_actor_id: auth.data.user.id };
  const result = parsed.kind === 'positioning_draft' && parsed.chatAccount
    ? await admin.rpc('opc_account_chat_start', { ...common, p_account_id: parsed.chatAccount })
    : await admin.rpc('runtime_start', { ...common, p_payload: { scope: parsed } });
  if (result.error?.code === 'P0001' && result.error.message === 'OPC_BUSINESS_ARCHIVED') throw new StagingAccessError('OPC_BUSINESS_ARCHIVED');
  if (result.error) throwIfContentBindingRefused(result.error);
  if (result.error && isSqlStagingRefusal(result.error.message)) throw new StagingAccessError(result.error.message);
  if (result.error) {
    if (['P0001', 'PT400', '42501'].includes(result.error.code)) throw new Error('RUNTIME_ADMISSION_DENIED');
    stagingRpcFailure(result.error);
  }
  return result.data;
}

/** A lookup never creates a conversation. The database serializes first sends across devices. */
export async function goalSession(user: SupabaseClient, admin: SupabaseClient, goal: GoalView, requestId?: string) {
  const auth = await user.auth.getUser();
  const denied = () => new TRPCError({ code: 'FORBIDDEN', message: 'TURN_SESSION_DENIED' });
  if (auth.error || !auth.data.user || !isEmailVerified(auth.data.user)) throw denied();
  const actor = auth.data.user.id;
  if (!await goalAccess(admin, actor)) throw denied();
  const { data, error } = await admin.rpc('goal_coach_session', {
    p_actor_id: actor, p_request_id: requestId ?? null, p_business_id: goal.businessId, p_view: goal.view,
    p_create: requestId !== undefined,
  });
  if (error?.code === '42501') throw denied();
  if (error) stagingRpcFailure(error);
  return { sessionId: requestId ? uuid.parse(data) : uuid.nullable().parse(data) };
}
