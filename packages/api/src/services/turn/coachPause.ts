/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { MentorInput } from './mentor';
import { swallow } from '../../lib/swallow';
import { saveCoachPause } from './resume';
import { z } from 'zod';
import { coachRevision, sameRevision, coachAccess, coachEnabled, coachScope, reservedCoach } from '../coachAccess';
import { listBusinesses } from '../opc/businessArchive';
import { agentTurnResult } from './agent/agentTurnResult';
import { turnClients, turnDatabase, TurnDatabaseError, type TurnDatabase } from './db';
import { mentorAnswer, mentorReplyBody } from './mentorInput';
import { deliveringResearch, operationsOnly, preparedResearch, type turnResearchStore } from './tools/benchmarkStore';
import { shownSoFar, REPLY_CUT_FAILURE } from './shownReply';

export const resumeScope = coachScope.extend({ moduleId: z.string().uuid(), stepId: z.string().min(1).max(128) });

type Journal = ReturnType<ReturnType<typeof turnResearchStore>['journal']>;
const researchCheckpoint = z.object({ operations: preparedResearch.shape.operations,
  discoveries: z.array(z.object({ state: z.string(), cursor: z.record(z.string(), z.unknown()) }).passthrough()).optional() }).passthrough();
export const pausedCoach = z.object({
  kind: z.literal('mentor'), moduleId: z.string().uuid(), stepId: z.string(), text: z.string(),
  notes: z.boolean().optional(), preview: z.string().optional(), organizeAfter: z.literal(true),
  revision: coachRevision.optional(), research: researchCheckpoint.optional(),
  answer: mentorAnswer.optional(), coach: coachScope, requestId: z.string().uuid(),
}).strict();

export async function storeMentorPause(db: TurnDatabase, input: MentorInput, turnId: number, preview: string, notes: boolean, research?: Journal) {
  const { actorId, sessionId, moduleId, stepId, text, organizeAfter, answer, researchRefreshId } = input;
  const data = { actorId, turnId, input: { kind: 'mentor', moduleId, stepId, text, organizeAfter,
    ...(research ? { research } : {}),
    ...(!input.coach && research ? { requestId: input.resume?.originalId ?? input.requestId } : {}),
    ...(input.coach ? { revision: input.coach.revision, coach: coachScope.strip().parse(input.coach), preview, notes,
      requestId: input.resume?.originalId ?? input.requestId } : {}),
    ...(answer ? { answer } : {}), ...(researchRefreshId ? { researchRefreshId } : {}) } };
  if (input.coach) return saveCoachPause(db, { ...data, sessionId }, operationsOnly(research));
  await swallow('turn_pause_save_failed', db.pauseSave(data), false, { category: 'ai' });
  return false;
}

export const finishRequest = z.object({ kind: z.literal('finishChangedCoach'), sessionId: z.string().uuid(),
  turnId: z.number().int().positive(), coach: resumeScope }).strict();

// Only the stored preview is deliverable. Never apply an organizer patch based on the obsolete version.
// turn_close serializes with carry and expiry. A losing close cannot write messages or charge again.
export async function finishPreview(db: TurnDatabase, actorId: string, turnId: number, prior: z.infer<typeof pausedCoach>, executionId?: string) {
  const shown = shownSoFar(prior.preview ?? '');
  const messages = shown ? [
    { role: 'user' as const, content: prior.text },
    { role: 'assistant' as const, content: mentorReplyBody(agentTurnResult(shown, shown, false).body, prior.stepId, prior.coach.roundId) },
  ] : [];
  const research = !shown ? operationsOnly(prior.research)
    : prior.research && executionId ? deliveringResearch(prior.research, executionId) : prior.research;
  return db.close({ actorId, turnId, messages, kind: shown ? 'completed' : 'failed', delivered: !!shown,
    ...(research ? { kindResult: { research } } : {}),
    refundAll: !shown, failureCode: shown ? REPLY_CUT_FAILURE : 'coach_step_changed:' + prior.requestId });
}

export async function finishChangedCoach(admin: SupabaseClient, user: SupabaseClient, actorId: string,
  input: z.infer<typeof finishRequest> | { draftId: string; sessionId: string; turnId: number }) {
  const { sessionId, turnId } = input;
  const db = turnDatabase(turnClients(admin));
  const read = await db.resumeRead({ actorId, sessionId, turnId }, true);
  const parsed = pausedCoach.safeParse(read.input);
  if (read.kind !== 'mentor' || !parsed.success) return false;
  const prior = parsed.data;
  const { coach, moduleId, stepId } = prior;
  if ('coach' in input) {
    const wanted = input.coach;
    if (moduleId !== wanted.moduleId || stepId !== wanted.stepId ||
      Object.entries(coach).some(([k, v]) => wanted[k as keyof typeof wanted] !== v)) return false;
  } else if (input.draftId !== coach.draftId) return false;
  const access = await coachAccess(admin, user, actorId, coach);
  const b = access?.bound;
  if (!b || access.moduleId !== moduleId || b.sessionId !== sessionId || b.projectId !== coach.projectId ||
    b.roundId !== coach.roundId || !access.stepIds.includes(stepId)) return false;
  // A later current step proves confirmation. An earlier one proves an invalidated prerequisite.
  if (access.stepId === stepId && !b.confirmed && b.version <= coach.version &&
    sameRevision(prior.revision, access.revision)) return false;
  await finishPreview(db, actorId, turnId, prior);
  return true;
}

// Run after a successful write, even if the browser disconnects. The same checks handle missed closes on re-entry.
export async function afterCoachEdit(admin: SupabaseClient, user: SupabaseClient, actorId: string, draftId: string) {
  if (!coachEnabled() || !(await reservedCoach(admin, actorId))?.enabled) return;
  const drafts = (await listBusinesses(admin, actorId)).filter(b => !b.isArchived).flatMap(b => b.drafts);
  const sessionId = drafts.find(d => d.draftId === draftId)?.sessionId;
  if (!sessionId) return;
  const readActive = async () => {
    const view = await admin.rpc('turn_session_view', { p_actor_id: actorId, p_session_id: sessionId, p_after_seq: 0 });
    if (view.error) throw view.error;
    return view.data?.activeTurn;
  };
  const active = await readActive();
  if (active?.kind !== 'mentor' || active.state !== 'paused' || active.pauseReason !== 'waiting_credits') return;
  try {
    await finishChangedCoach(admin, user, actorId, { draftId, sessionId, turnId: active.turnId });
  } catch (error) {
    if (!(error instanceof TurnDatabaseError) || error.code !== 'TURN_RESUME_DENIED') throw error;
    // Another edit, resume or expiry may have won after the first view. Never retry the close.
    const latest = await readActive();
    if (latest === null || (Number.isSafeInteger(latest?.turnId) && latest.turnId !== active.turnId)
      || (latest?.turnId === active.turnId && ['running', 'closed', 'stopping'].includes(latest.state))) return;
    throw error;
  }
}
