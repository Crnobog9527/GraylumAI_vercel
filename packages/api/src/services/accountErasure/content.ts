/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { GROWTH_PLATFORMS } from '../../shared/growth/platforms';
import { scheduleErasureManifestSync } from './offdbManifest';
import { logger } from '../../lib/logger';
import { currentRequestTiming } from '../turn/provider/timing';

export const contentTarget = z.object({
  kind: z.enum(['answer', 'session', 'artifact', 'content']),
  id: z.string().uuid(),
}).strict();
/**
 * Owner 2026-10-13: like ChatGPT and Claude, a user deletes a whole conversation, never one answer.
 * The `answer` scope stays in the database functions for internal use; the user-facing API refuses it.
 */
export function assertUserErasable(kind: z.infer<typeof contentTarget>['kind']) {
  if (kind === 'answer') throw new TRPCError({ code: 'FORBIDDEN', message: 'CONTENT_ERASURE_SCOPE_DISABLED' });
}
export const contentConfirmation = contentTarget.extend({
  previewHash: z.string().regex(/^[a-f0-9]{64}$/),
  acknowledged: z.literal(true),
}).strict();
type Database = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{
  data: unknown; error: { code?: string; message?: string } | null;
}> };
const workImpact = z.object({
  id: z.string().uuid(), workItemId: z.string().uuid(), workTitle: z.string().min(1).optional(), platform: z.enum(GROWTH_PLATFORMS),
}).strict();
const previewResult = contentTarget.extend({
  affectedSources: z.array(z.union([
    z.object({ kind: z.enum(['account', 'work_item', 'reference', 'content']), id: z.string().uuid() }).strict(),
    workImpact.extend({ kind: z.literal('platform_version'), version: z.number().int().positive(), published: z.boolean() }),
    workImpact.extend({ kind: z.enum(['retained_rewrite', 'retained_basis', 'retained_revision']), version: z.number().int().positive() }),
    z.object({
      kind: z.literal('shared_version'), id: z.string().uuid(), workItemId: z.string().uuid(), workTitle: z.string().min(1).optional(),
      part: z.enum(['brief', 'copy', 'script']), version: z.number().int().positive(),
    }).strict(),
    workImpact.extend({ kind: z.literal('trial'), revision: z.number().int().positive() }),
  ])),
  alreadyDeleted: z.boolean(), affectedExecutions: z.number().int().nonnegative(),
  preservedSavedVersions: z.number().int().nonnegative(), previewHash: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
const confirmationResult = contentTarget.extend({
  status: z.enum(['deleted', 'review_required']), alreadyDeleted: z.boolean(),
  preservedSavedVersions: z.number().int().nonnegative(), financialReviewCount: z.number().int().nonnegative(),
}).strict();
const failures = {
  CHAT_SAVE_FAILED: 'PRECONDITION_FAILED',
  LIBRARY_ACCOUNT_CLOSED: 'FORBIDDEN',
  CONTENT_NOT_FOUND: 'NOT_FOUND',
  CONTENT_ERASED: 'PRECONDITION_FAILED',
  CONTENT_ERASURE_PREVIEW_CHANGED: 'CONFLICT',
  CONTENT_ERASURE_BUSY: 'CONFLICT',
} as const;
type FailureContext = { operation: string; sessionId?: string; reasonCode?: string };
function fail(error: { code?: string; message?: string } | null,
  context: FailureContext = { operation: 'content_erasure' }): never {
  const name = error?.message as keyof typeof failures;
  if (name && name in failures) throw new TRPCError({ code: failures[name], message: name });
  const databaseCode = error?.code && /^(?:[A-Z0-9]{5}|PGRST[0-9]{3})$/.test(error.code) ? error.code : undefined;
  const reasonCode = context.reasonCode ?? (databaseCode === '57014' ? 'DATABASE_TIMEOUT'
    : databaseCode === '55P03' || databaseCode === '40P01' ? 'DATABASE_LOCKED'
    : databaseCode?.startsWith('08') ? 'DATABASE_CONNECTION'
    : databaseCode === 'P0001' ? 'DATABASE_REJECTED' : 'DATABASE_ERROR');
  logger.error('api', 'content_erasure_unavailable', { ...context, reasonCode, databaseCode });
  // PostgREST received the database's statement cancellation: the RPC transaction rolled back.
  // Unlike a lost response or a transport timeout, this has a known outcome and must not auto-retry.
  if (databaseCode === '57014' && context.operation === 'conversation_mark') {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'CONTENT_ERASURE_TIMEOUT' });
  }
  // Neither database text nor an error cause carrying private content is exposed.
  throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'CONTENT_ERASURE_UNAVAILABLE' });
}
export async function previewContentErasure(database: Database | null | undefined, actorId: string,
  input: z.infer<typeof contentTarget>) {
  if (!database) fail(null);
  const target = contentTarget.parse(input);
  const response = await database.rpc('content_erasure_preview', { a: actorId, k: target.kind, target: target.id });
  if (response.error) fail(response.error);
  const parsed = previewResult.safeParse(response.data);
  if (!parsed.success || parsed.data.id !== target.id || parsed.data.kind !== target.kind) fail(null);
  return parsed.data;
}
export async function confirmContentErasure(database: Database | null | undefined, actorId: string,
  input: z.infer<typeof contentConfirmation>) {
  if (!database) fail(null);
  const target = contentConfirmation.parse(input);
  const response = await database.rpc('content_erasure_confirm', {
    a: actorId, k: target.kind, target: target.id, expected_hash: target.previewHash,
  });
  if (response.error) fail(response.error);
  const parsed = confirmationResult.safeParse(response.data);
  if (!parsed.success || parsed.data.id !== target.id || parsed.data.kind !== target.kind) fail(null);
  scheduleErasureManifestSync(database);
  return parsed.data;
}
export const conversationTarget = z.object({ sessionId: z.string().uuid() }).strict();
const revision = z.string().regex(/^[a-f0-9]{64}$/);
export const protectedDeletion = conversationTarget.extend({
  choice: z.object({decision: z.enum(['save','discard']), revision}).strict().optional(),
});
const count = z.number().int().nonnegative();
export async function previewConversation(database: Database, actor: string, sessionId: string) {
  const result = await database.rpc('opc_chat_delete', {a:actor, sid:sessionId, decision:'preview', expected:null});
  if (result.error) fail(result.error);
  return z.object({revision, messages:count, drafts:count, notes:count, results:count, comparisons:count,
    restrictedReport:z.boolean().optional()}).strict().parse(result.data);
}
/** Old clients and pending retries without a choice may only erase empty or already erased sessions. */
export async function eraseConversation(database: Database | null | undefined, actorId: string,
  input: z.infer<typeof protectedDeletion>) {
  const { sessionId, choice } = protectedDeletion.parse(input);
  const context = { operation: 'conversation_mark', sessionId };
  if (!database) fail(null, { ...context, reasonCode: 'DATABASE_UNCONFIGURED' });
  const finish = currentRequestTiming()?.enter('host');
  logger.info('api', 'conversation_erasure_started', context);
  try {
    let response;
    try {
      response = await database.rpc('opc_chat_delete', { a: actorId, sid: sessionId,
        decision: choice?.decision ?? 'empty', expected: choice?.revision ?? null });
    } catch {
      fail(null, { ...context, reasonCode: 'TRANSPORT_FAILURE' });
    }
    if (response.error) fail(response.error, context);
    const parsed = confirmationResult.safeParse(response.data);
    if (!parsed.success || parsed.data.id !== sessionId || parsed.data.kind !== 'session') {
      fail(null, { ...context, reasonCode: 'INVALID_RESPONSE' });
    }
    // The mark recorded the deletion in the database outbox (0227); push it off-database now,
    // best effort, like every other confirmed deletion (backup-restore replay runbook).
    scheduleErasureManifestSync(database);
    return parsed.data;
  } finally {
    finish?.();
  }
}
/**
 * Physical cleanup of a marked conversation: the unchanged content_erasure_confirm on its
 * already-deleted path (no preview hash; an unmarked session is refused). Busy is not an error
 * here: the account-erasure cron sweeps whatever is left.
 */
export async function cleanUpConversation(database: Database | null | undefined, actorId: string,
  input: z.infer<typeof conversationTarget>) {
  const { sessionId } = conversationTarget.parse(input);
  const context = { operation: 'conversation_cleanup', sessionId };
  if (!database) fail(null, { ...context, reasonCode: 'DATABASE_UNCONFIGURED' });
  const response = await database.rpc('content_erasure_confirm', { a: actorId, k: 'session', target: sessionId, expected_hash: null });
  if (response.error?.message === 'CONTENT_ERASURE_BUSY') return { cleaned: false, reviewRequired: false };
  if (response.error) fail(response.error, context);
  const parsed = confirmationResult.safeParse(response.data);
  if (!parsed.success || parsed.data.id !== sessionId || parsed.data.kind !== 'session') fail(null, { ...context, reasonCode: 'INVALID_RESPONSE' });
  // Unresolved money on the deleted conversation is reported here, as the confirm call used to.
  return { cleaned: true, reviewRequired: parsed.data.status === 'review_required' };
}
const sweepPage = z.object({
  cleaned: z.number().int().nonnegative(), pending: z.number().int().nonnegative(), failed: z.number().int().nonnegative(),
  more: z.boolean(), afterAt: z.string().nullable(), afterId: z.string().uuid().nullable(),
}).strict();
export type ConversationSweep = { cleaned: number; pending: number; failed: number; more: boolean };
type SweepDatabase = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{
  data: unknown; error: { code?: string; message?: string } | null;
}> & { abortSignal?: (signal: AbortSignal) => PromiseLike<{ data: unknown; error: { message?: string } | null }> } };
/**
 * Cron backstop (0231): pages through every marked conversation the client did not finish. A pass
 * that ends with busy (pending) or failed rows starts again from the oldest, up to three passes,
 * while the route's shared deadline allows. The result describes the last pass: anything still
 * pending, failed or unreached (`more`) fails the run, so the 24-hour cleanup bound is never missed
 * silently. Each page call is bounded by the time left.
 */
export async function sweepErasedConversations(database: SweepDatabase, deadline: number, now = () => Date.now()) {
  let cleaned = 0;
  let last: ConversationSweep = { cleaned: 0, pending: 0, failed: 0, more: true };
  for (let pass = 0; pass < 3 && deadline - now() > 3_000; pass += 1) {
    const current: ConversationSweep = { cleaned: 0, pending: 0, failed: 0, more: true };
    let cursor: { afterAt: string | null; afterId: string | null } = { afterAt: null, afterId: null };
    while (current.more && deadline - now() > 3_000) {
      // One conversation per call: each RPC is its own transaction, so every finished cleanup is
      // committed and an abort at the deadline loses at most the one in progress.
      const call = database.rpc('content_erasure_sweep_sessions', {
        lim: 1, after_at: cursor.afterAt, after_id: cursor.afterId,
      });
      const response = await (call.abortSignal ? call.abortSignal(AbortSignal.timeout(deadline - now())) : call);
      if (response.error) throw new Error('CONTENT_ERASURE_SWEEP_FAILED');
      const page = sweepPage.parse(response.data);
      current.cleaned += page.cleaned; current.pending += page.pending; current.failed += page.failed;
      current.more = page.more;
      cursor = page;
    }
    cleaned += current.cleaned;
    last = current;
    if (current.more || (!current.pending && !current.failed)) break;
  }
  return { ...last, cleaned };
}
/** Recognize only the exact database tombstone refusal; other errors stay private. */
export function throwIfContentErased(error: unknown) {
  if (typeof error === 'object' && error !== null && 'code' in error && 'message' in error
    && error.code === '42501' && error.message === 'CONTENT_ERASED') {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'CONTENT_ERASED' });
  }
}
