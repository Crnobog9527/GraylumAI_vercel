/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { goalView } from '../../shared/coachScope';
import { pausedCoach, resumeScope } from './coachPause';
import { admitCoach, sameRevision } from '../coachAccess';
import { z } from 'zod';
import { runChatTurn, type ChatDeps } from './chat';
import { turnDatabase, TurnDatabaseError } from './db';
import { runMentorTurn } from './mentor';
import { mentorAnswer } from './mentorInput';
import type { TurnEvent } from './sse';

/*
 * CORE-PATH-V2 2.2: POST /api/turn with kind=resume. The paused turn says what it was (saved at the pause, turn_pause_save) and what it
 * has left, and the same kind runs again from those. Nothing comes from the page, so any device can continue. A pause whose
 * save failed cannot continue: it ends now as the 24-hour expiry would, refunded in full, and the conversation is free again.
 */
const reference = z.object({ kind: z.literal('library_document'), documentId: z.string().uuid(), version: z.number().int().positive() });
const saved = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('chat'), goal: goalView.optional(), text: z.string(),
    chosen: z.object({ moduleId: z.string().optional(), references: z.array(reference).optional() }).optional(),
    workItem: z.boolean().optional(), workRequest: z.string().uuid().optional() }),
  z.object({ kind: z.literal('mentor'), moduleId: z.string(), stepId: z.string(), text: z.string(), organizeAfter: z.boolean(),
    requestId: z.string().uuid().optional(),
    answer: mentorAnswer.optional(), researchRefreshId: z.string().optional() }),
]);

// resumeRead verifies actor, active session and credit pause. turn_open repeats that under lock.
// Bind the frozen input to the page AND today's registration, step and version. Never take replacement text.
export async function coachResume(deps: ChatDeps, user: SupabaseClient, actorId: string,
  input: { sessionId: string; requestId: string; resumeOf: number; coach: z.infer<typeof resumeScope> }) {
  const { sessionId, requestId, resumeOf, coach: requested } = input;
  const read = await turnDatabase(deps.clients).resumeRead({ actorId, sessionId, turnId: resumeOf });
  const parsed = pausedCoach.safeParse(read.input);
  if (read.kind !== 'mentor' || !parsed.success) return null;
  const prior = parsed.data;
  const { moduleId, stepId, text, answer } = prior;
  if (moduleId !== requested.moduleId || stepId !== requested.stepId ||
    Object.entries(prior.coach).some(([k, v]) => requested[k as keyof typeof requested] !== v)) return null;
  const coach = await admitCoach(deps.admin, user, actorId, { ...prior, sessionId });
  if (!coach || (!prior.revision && coach.upstream?.length) || !sameRevision(prior.revision, coach.revision)) return null;
  return { actorId, sessionId, requestId, moduleId, stepId, text, organizeAfter: true, coach,
    ...(answer ? { answer } : {}), resume: { of: resumeOf, read, originalId: prior.requestId } };
}

export async function runResumedTurn(deps: ChatDeps, input: { actorId: string; sessionId: string; requestId: string; resumeOf: number; goalOnly?: boolean },
  emit: (event: TurnEvent) => void): Promise<void> {
  const db = turnDatabase(deps.clients), { actorId, sessionId, requestId, resumeOf } = input;
  let read;
  try { read = await db.resumeRead({ actorId, sessionId, turnId: resumeOf }); }
  catch (error) { return emit({ type: 'error', code: error instanceof TurnDatabaseError ? error.code : 'TURN_RESUME_DENIED' }); }
  // Even if the pilot reservation has been removed, its stored turns cannot use the unscoped route.
  if (read.input && typeof read.input === 'object' && 'coach' in read.input) return emit({ type: 'error', code: 'TURN_RESUME_DENIED' });
  const asked = saved.safeParse(read.input);
  if (input.goalOnly && (!asked.success || asked.data.kind !== 'chat' || !asked.data.goal))
    return emit({ type: 'error', code: 'TURN_RESUME_DENIED' });
  if (!asked.success) {
    await db.close({ actorId, turnId: resumeOf, kind: 'expired', messages: [], delivered: false, refundAll: true, failureCode: 'resume_input_lost' });
    return emit({ type: 'error', code: 'TURN_RESUME_INPUT_LOST' });
  }
  const resume = { of: resumeOf, read }, ids = { actorId, sessionId, requestId, resume };
  if (asked.data.kind === 'chat') {
    const { text, chosen, workItem, workRequest, goal } = asked.data;
    return runChatTurn(deps, { ...ids, text, ...(goal ? { goal } : {}), ...(workItem ? { workItem } : {}), ...(workRequest ? { workRequest } : {}),
      ...(chosen ? { chosen: { ...chosen } as never } : {}) }, emit);
  }
  const { moduleId, stepId, text, organizeAfter, answer, researchRefreshId } = asked.data;
  return runMentorTurn(deps as never, { ...ids, resume: { ...resume, originalId: asked.data.requestId },
    moduleId, stepId, text, organizeAfter, ...(answer ? { answer } : {}),
    ...(researchRefreshId ? { researchRefreshId } : {}) } as never, emit);
}
