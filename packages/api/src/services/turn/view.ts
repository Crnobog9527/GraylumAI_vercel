/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
export { coachAccess } from '../coachAccess';
import { goalView } from '../../shared/coachScope';
import { goalAccess } from './goalCoach';
import { coachRevision, coachScope } from '../coachAccess';
import { z } from 'zod';
import { openingRequestId } from '../../shared/opcQuestions';
import { IMAGE_STEP_REASONS } from './sse';
import type { TurnClients } from './db';

/*
 * CORE-PATH-V2 V2-5b, refresh recovery (Owner 10-02, #595): GET /api/turn?sessionId=&afterSeq= answers, after a reload, whether
 * this conversation's turn is still running (so the page shows it and waits), its latest closed turn and the messages saved
 * after afterSeq (so the result appears without the user doing anything). One read on the read client (a replica later, 3.3.2
 * item 5); nothing is written and no turn is affected. A failure is a fixed code; the page shows its one-line retry only then.
 */
const coachPause = z.object({ revision: coachRevision.optional(), requestId: z.string().uuid().optional(),
  stepId: z.string(), coach: z.object({ version: z.int().nonnegative() }),
  notes: z.boolean(), preview: z.string(), kind: z.literal('mentor') });
const lookup = coachScope.extend({ rootRequestId:z.string().uuid(), moduleId:z.string().uuid(),
  stepId:z.string().min(1).max(128), confirmationId:z.string().uuid().optional(), knownTurnId:z.int().positive().optional() });
const match = z.string().max(1024).transform(text => {
  try { return JSON.parse(text) as unknown; } catch { return null; }
}).pipe(lookup);
const requestedGoal = z.string().max(256).transform(text => {
  try { return JSON.parse(text) as unknown; } catch { return null; }
}).pipe(goalView);
const viewRequest = z.object({ goal: requestedGoal.optional(), match: match.optional(), coach: z.literal('1').optional(), sessionId: z.string().uuid(),
  beforeSeq: z.coerce.number().int().positive().max(2147483647).optional(),
  afterSeq: z.coerce.number().int().min(0).max(1_000_000).default(0) }).strict();
const turnView = z.object({
  matchedClose: z.object({ rootRequestId:z.string().uuid(), turnId:z.int().positive(), delivered:z.boolean(),
    closeKind:z.string(), failureCode:z.string().regex(/^[a-zA-Z0-9_]+$/).nullable() }).nullable().optional(),
  activeTurn: z.object({ turnId: z.number().int().positive(), kind: z.string(), state: z.enum(['opening', 'running', 'stopping', 'paused']),
    coachPause: z.object({ revision: coachRevision.optional(), requestId: z.string().uuid().optional(), stepId: z.string(), version: z.number(),
      preview: z.string(), notes: z.boolean() }).optional(),
    pauseReason: z.string().nullable(), openedAt: z.string(), updatedAt: z.string() }).nullable(),
  lastTurn: z.object({ rootRequestId: z.string().uuid().optional(), turnId: z.number().int().positive(), kind: z.string(), closeKind: z.string(),
    failureCode: z.string().nullable(),
    settlement: z.enum(['pending', 'done']).nullable(), chargedCredits: z.number().int().nullable(), closedAt: z.string() }).nullable(),
  messages: z.array(z.object({ seq: z.number().int().positive(), role: z.enum(['user', 'assistant']), turnId: z.number().int().nullable(),
    content: z.string(), /** The turn's request id, a topic reply's handle (V2-10b). */ requestId: z.string().uuid().nullable().optional(),
    /** A Skill reply of a work item (V2-10b C2). */ workSkill: z.boolean().nullable().optional(),
    /** The request a resumed turn continues. */ rootRequestId: z.string().uuid().nullable().optional(),
    /** The steps the reply showed while it was written (turn_chat_steps_apply); absent for a reply written before they were kept. Steps of
     *  another shape are left out, never the whole conversation. */
    steps: z.array(z.object({ id: z.string().max(8), tool: z.enum(['load_skill', 'research', 'read_source', 'coach_review', 'image', 'other']),
      state: z.enum(['done', 'failed', 'skipped']), label: z.string().max(80).optional(), count: z.number().int().min(0).optional(),
      reason: z.enum(['no_brand', ...IMAGE_STEP_REASONS]).optional(), job: z.string().uuid().optional() }))
      .nullable().optional().catch(null),
    /** BILL-ACTUAL (0554): an assistant reply cut where the balance ran out, which the page offers to continue (continueOf). */
    balanceCut: z.boolean().nullable().optional() })),
  // The paid tool calls behind these replies, for the work rows after a reload. Absent until migration 0441.
  calls: z.array(z.object({ turnId: z.number().int(), seq: z.number().int(), toolName: z.string().nullable(), status: z.string(),
    usage: z.unknown(), q: z.unknown(), multiplier: z.unknown(), arguments: z.string().nullable() })).default([]),
});
export type TurnView = z.infer<typeof turnView>;

export type TurnViewDeps = {
  authorizeCoach?: (actor:string, sessionId:string, scope:Omit<z.infer<typeof lookup>, 'rootRequestId'>) => Promise<boolean>;
  authenticate: (request: Request) => Promise<string | null>;
  databaseHost: { declared: string | undefined; actual: string };
  clients: TurnClients;
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const KNOWN = /\b(TURN_ACCOUNT_DENIED|TURN_SESSION_DENIED|TURN_SESSION_ERASED)\b/;

const refused = (error: { message?: string }) => {
  const code = KNOWN.exec(error.message ?? '')?.[1];
  return json(code ? 403 : 503, { error: code ?? 'TURN_VIEW_UNAVAILABLE' });
};

export async function handleTurnView(request: Request, deps: TurnViewDeps): Promise<Response> {
  const params = Object.fromEntries(new URL(request.url).searchParams);
  const input = viewRequest.safeParse(params);
  if (!input.success || (input.data.match && !input.data.coach)) return json(400, { error: 'TURN_REQUEST_INVALID' });
  if (input.data.beforeSeq && (!input.data.goal || input.data.coach || params.afterSeq !== undefined))
    return json(400, { error: 'TURN_REQUEST_INVALID' });
  if (!deps.databaseHost.declared || deps.databaseHost.declared !== deps.databaseHost.actual) return json(503, { error: 'TURN_DATABASE_MISMATCH' });
  let actorId: string | null;
  try { actorId = await deps.authenticate(request); } catch { actorId = null; }
  if (!actorId) return json(401, { error: 'TURN_UNAUTHENTICATED' });
  // The conversation's scope first: the whole old chain, kept off the view itself (V2-5d).
  const allowed = await deps.clients.read.rpc('session_view_allowed', { p_actor_id: actorId, p_session_id: input.data.sessionId });
  if (allowed.error) return refused(allowed.error);
  // A session that is not the actor's answers NULL, and turn_session_view says why; a false is a scope refused.
  if (allowed.data === false) return json(403, { error: 'TURN_SESSION_DENIED' });
  // Goal history uses a signed cursor inside the existing RPC. Ordinary clients only use afterSeq.
  const cursor = input.data.beforeSeq ? -input.data.beforeSeq : input.data.afterSeq;
  const args = { p_actor_id: actorId, p_session_id: input.data.sessionId, p_after_seq: cursor };
  const pending = input.data.match;
  const readCoach = async (binding: z.infer<typeof lookup>) => {
    const { rootRequestId, ...scope } = binding;
    if (allowed.data !== true || !await deps.authorizeCoach?.(actorId, input.data.sessionId, scope))
      return { error: { message: 'TURN_SESSION_DENIED' }, data: null };
    // Only this server-derived identity can identify an opening across note edits.
    const openingId = openingRequestId(scope.draftId, scope.roundId, scope.stepId, 'coach');
    return deps.clients.read.rpc('turn_coach_session_view', { ...args, p_root_request_id: rootRequestId,
      p_coach_scope: !scope.confirmationId && openingId === rootRequestId ? { ...scope, openingId } : scope });
  };
  const { data, error } = pending ? await readCoach(pending) : await deps.clients.read.rpc('turn_session_view', args);
  if (error) return refused(error);
  const goal = input.data.goal;
  if (goal || data?.goal != null) {
    if (!goal || input.data.coach || data?.goal?.businessId !== goal.businessId || data.goal.view !== goal.view)
      return json(403, { error: 'TURN_SESSION_DENIED' });
    try {
      if (!await goalAccess(deps.clients.read, actorId)) return json(403, { error: 'TURN_SESSION_DENIED' });
    } catch { return json(503, { error: 'TURN_VIEW_UNAVAILABLE' }); }
  }
  const view = turnView.safeParse(data);
  if (!view.success || (pending && view.data.matchedClose === undefined)
    || (view.data.matchedClose && view.data.matchedClose.rootRequestId !== pending?.rootRequestId)) return json(503, { error: 'TURN_VIEW_UNAVAILABLE' });
  // The original request is stored on the verified, undelivered close. Return the stable
  // reason everywhere, and expose the correlation id only in the scoped coach view.
  const last = view.data.lastTurn;
  if (last?.kind === 'mentor' && last.failureCode && last.closeKind !== 'completed') {
    const [code, requestId] = last.failureCode.split(':');
    const root = z.string().uuid().safeParse(requestId);
    if (code && root.success) {
      last.failureCode = code;
      if (input.data.coach) last.rootRequestId = root.data;
    }
  }
  const active = view.data.activeTurn;
  if (input.data.coach && active?.kind === 'mentor' && active.state === 'paused' && active.pauseReason === 'waiting_credits') {
    // The hidden pause envelope also contains private input and replay receipts. Only return the visible preview and opaque binding.
    const saved = await deps.clients.read.rpc('turn_resume_read', {
      p_actor_id: actorId, p_session_id: input.data.sessionId, p_turn_id: active.turnId,
    });
    const pause = coachPause.safeParse(saved.data?.input);
    if (!saved.error && pause.success) {
      const { revision, requestId, stepId, coach, preview, notes } = pause.data;
      active.coachPause = { revision, requestId, stepId, version: coach.version, preview, notes };
    }
  }
  return json(200, view.data);
}
