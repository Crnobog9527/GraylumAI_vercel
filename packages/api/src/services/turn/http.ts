/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { goalView } from '../../shared/coachScope';
import { goalCoachEnabled } from '../firstLoopAccess';
import { admitCoachReport, type AdmittedCoach, admitCoach, coachScope, reservedCoach } from '../coachAccess';
import { chatImagesField } from './provider/imageInput';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { compareSkillInput, loadCompareTurnParts } from '../fusion/compareLoad';
import { ENDED_STATES } from '../fusion/reviewRecord';
import { runChatTurn, type ChatDeps } from './chat';
import { runMinutesTurn } from './minutes';
import { runCompareTurn } from './compare';
import { codeOf, juryTurn } from './jury';
import { reportTurnRequest, runReportTurn } from './report';
import { runMentorTurn } from './mentor';
import { finishChangedCoach, finishRequest, resumeScope } from './coachPause';
import { coachResume, runResumedTurn } from './resumeTurn';
import { mentorAnswer } from './mentorInput';
import { planTurnRequest, runPlanTurn } from './plan';
import { storable } from './storableText';
import { eventStream, type StreamEvent } from './sse';
import { markStage, reportStages, withStageTimer } from './stageTiming';
import { swallow } from '../../lib/swallow';
import { withContentScreen, type ContentScreen } from '../moderation/screen';

/*
 * CORE-PATH-V2 2.2: POST /api/turn, one turn per request, answered as one event stream. Before anything opens: the request
 * shape, the deployment's declared database host against the host it actually connects to (2.8: the only environment check
 * left, refusing a deployment that points at the wrong database), the signed-in account and the request rate limit.
 */
const common = { sessionId: z.string().uuid(), requestId: z.string().uuid() };
export const turnRequest = z.discriminatedUnion('kind', [
  // V2-10: what the composer chose for this message: a Skill the model loads first, library documents it reads first.
  z.object({ kind: z.literal('chat'), ...common, text: z.string().trim().min(1).max(200_000), moduleId: z.string().uuid().optional(),
    workItem: z.literal(true).optional(), goal: goalView.optional(),
    references: z.array(z.object({ kind: z.literal('library_document'), documentId: z.string().uuid(),
      version: z.number().int().positive() }).strict()).min(1).max(8).optional(),
    // PUBLISH-MONITOR B2: JPEG data URLs for this message only (chatImage.ts checks them and keeps them nowhere).
    images: chatImagesField.optional(),
    // BILL-ACTUAL (Owner 12-08): go on with a reply cut where the balance ran out ("充值后继续"); the text is the page's label of
    // the button, never sent to the model. Only a plain continuation: no Skill, documents, images or work item.
    continueOf: z.number().int().positive().optional() }).strict(),
  // V2-5: the positioning mentor. moduleId is the draft's module (the turn is quoted for its model; turn_open refuses any other);
  // text is the user's words, or the host's opening marker. 8000 characters, as the old mentor request.
  z.object({ kind: z.literal('mentor'), ...common, coach: coachScope.optional(), moduleId: z.string().uuid(), stepId: z.string().min(1).max(128),
    text: z.string().trim().min(1).max(8000), organizeAfter: z.boolean(), answer: mentorAnswer.optional(),
    researchRefreshId: z.string().uuid().optional(),
    // Owner 2026-12-15: the message's images, as a free chat's (turnImages.ts).
    images: chatImagesField.optional(),
    // BILL-ACTUAL: as chat's continueOf, in the same module and step; no answer, refresh or organizer (mentor.ts refuses them).
    continueOf: z.number().int().positive().optional() }).strict(),
  // CONTENT-CONVERSATION-2: the minutes of this conversation ("整理纪要" / "整理本选题"); a button press or the chat's request.
  z.object({ kind: z.literal('minutes'), ...common }).strict(),
  // V2-10: continue a turn paused for credits. What the user asked was saved at the pause, so any device can send this.
  z.object({ kind: z.literal('resume'), ...common, resumeOf: z.number().int().positive(), coach: resumeScope.optional() }).strict(),
  finishRequest,
  reportTurnRequest.extend({ coach: coachScope.optional() }),
  planTurnRequest,
  // V2-7b: as the old compare request. Everything else is read and checked on the server (compare.ts).
  z.object({ kind: z.literal('compare'), ...common, question: z.string().trim().min(1).max(20_000),
    modelIds: z.array(z.string().uuid()).min(1).max(8), skill: compareSkillInput.optional() }).strict(),
  // V2-7b: as the old review start. The conversation is the review's draft conversation, so the request names none. Adopting a
  // revised report is not a turn (Owner 10-20: no charge, no model call): it stays on R14.
  z.object({ kind: z.literal('jury'), requestId: common.requestId, draftId: z.string().uuid(), sourceVersionId: z.string().uuid(),
    acceptedCredits: z.number().int().positive().optional() }).strict(),
]);

export type TurnHttpDeps = {
  authenticate: (request: Request) => Promise<string | null>;
  rateLimited: (actorId: string) => Promise<boolean>;
  databaseHost: { declared: string | undefined; actual: string };
  chat: ChatDeps;
  /** The check of what the user sends, before a turn opens (services/moderation). */
  screen: ContentScreen;
  /** The signed-in user's own client: a compare's Skill goes through the user-scoped checks of an ordinary turn. */
  userClient: (request: Request) => SupabaseClient;
  /** After the response, the server advances a started review (fusion/background.ts). */
  handReview: (reviewId: string) => void;
};

const json = (status: number, code: string) =>
  new Response(JSON.stringify({ error: code }), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

/** Starts the review and its turn; the groups run on the server after the response, so the stream ends here. */
async function runJuryStart(deps: TurnHttpDeps, actorId: string, input: Extract<z.infer<typeof turnRequest>, { kind: 'jury' }>,
  emit: (event: StreamEvent) => void) {
  const { admin, clients, slots, transport, pricing, newWork } = deps.chat;
  const { requestId, draftId, sourceVersionId, acceptedCredits } = input;
  let view;
  try {
    view = await juryTurn({ admin, clients, slots, transport, pricing, calls: newWork.calls, message: newWork.message }, actorId)
      .start({ requestId, draftId, sourceVersionId, ...(acceptedCredits === undefined ? {} : { acceptedCredits }) });
  } catch (error) { return emit({ type: 'error', code: codeOf(error) }); }
  // A request id already used on the old review path has no turn: it is not this request.
  if (!view.turnId) return emit({ type: 'error', code: 'TURN_REQUEST_CONFLICT' });
  if (!ENDED_STATES.has(view.state)) deps.handReview(view.reviewId);
  const frozen = z.object({ fixedPrice: z.object({ credits: z.number(), holdCredits: z.number() }) }).safeParse(view.config);
  emit({ type: 'review', turnId: view.turnId, reviewId: view.reviewId, state: view.state,
    reservedCredits: frozen.success ? frozen.data.fixedPrice.credits + frozen.data.fixedPrice.holdCredits : 0 });
}

/** The stream of one turn; its stage timing line (stageTiming.ts) is written when the stream ends, with how it ended. */
function stream(run: (emit: (event: StreamEvent) => void) => Promise<void>, onCancel?: () => void): Response {
  return eventStream(async emit => {
    let outcome = 'ended';
    try {
      await run(event => {
        if (event.type === 'error') outcome = event.code;
        else if (event.type === 'result' || event.type === 'review') outcome = event.type;
        emit(event);
      });
    } finally { reportStages(outcome); }
  }, onCancel);
}

export async function handleTurnRequest(request: Request, deps: TurnHttpDeps): Promise<Response> {
  let input;
  // Cleaned before it is checked: a NUL or half an emoji in any text of the request (storableText.ts).
  try { input = turnRequest.parse(storable(await request.json())); } catch { return json(400, 'TURN_REQUEST_INVALID'); }
  return withStageTimer(input.kind, () => answerTurn(request, deps, input));
}

async function answerTurn(request: Request, deps: TurnHttpDeps, input: z.infer<typeof turnRequest>): Promise<Response> {
  markStage('parse');
  if (!deps.databaseHost.declared || deps.databaseHost.declared !== deps.databaseHost.actual) return json(503, 'TURN_DATABASE_MISMATCH');
  const actorId = await swallow('turn_authenticate_failed', deps.authenticate(request), null, { category: 'auth' });
  markStage('auth');
  if (!actorId) return json(401, 'TURN_UNAUTHENTICATED');
  // A limiter that cannot answer refuses (fails closed).
  const limited = await swallow('turn_rate_limit_unavailable', deps.rateLimited(actorId), true, { category: 'api' });
  markStage('rateLimit');
  if (limited) return json(429, 'TURN_RATE_LIMITED');
  const pilot = await swallow('coach_config_failed', reservedCoach(deps.chat.admin, actorId), false as const);
  if (pilot === false) return json(503, 'TURN_CONFIGURATION');
  if (input.kind === 'finishChangedCoach') {
    const ended = pilot?.enabled && await swallow('coach_finish_denied',
      finishChangedCoach(deps.chat.admin, deps.userClient(request), actorId, input), false);
    return ended ? Response.json({ ok: true }) : json(403, 'TURN_MENTOR_DENIED');
  }
  const goalChat = input.kind === 'chat' && input.goal;
  if (goalChat && (!goalCoachEnabled() || input.workItem || input.moduleId || input.references || input.images || pilot?.enabled === false))
    return json(403, 'TURN_SESSION_DENIED');
  if (input.kind === 'resume' && pilot?.enabled && !input.coach && goalCoachEnabled()) {
    return stream(emit => runResumedTurn(deps.chat, { ...input, actorId, goalOnly: true }, emit));
  }
  if (input.kind === 'resume' && (pilot || input.coach)) {
    if (!pilot?.enabled || !input.coach) return json(403, 'TURN_MENTOR_DENIED');
    const resumed = await swallow('coach_resume_denied',
      coachResume(deps.chat, deps.userClient(request), actorId, { ...input, coach: input.coach }), null);
    if (!resumed) return json(403, 'TURN_MENTOR_DENIED');
    return stream(emit => runMentorTurn(deps.chat, resumed, emit));
  }
  let coach: AdmittedCoach | null = null;
  if (input.kind === 'report' && (pilot || input.coach)) {
    if (!pilot?.enabled || !input.coach || !await swallow('coach_report_denied',
      admitCoachReport(deps.chat.admin, deps.userClient(request), actorId, input), false))
      return json(403, 'TURN_MENTOR_DENIED');
  } else if ((pilot && !goalChat) || (input.kind === 'mentor' && input.coach)) {
    if (!pilot?.enabled || input.kind !== 'mentor' || !input.coach || input.images || input.researchRefreshId
      || input.continueOf || !input.organizeAfter)
      return json(403, 'TURN_MENTOR_DENIED');
    coach = await swallow('coach_access_failed', admitCoach(deps.chat.admin, deps.userClient(request), actorId, input), null);
    if (!coach) return json(403, 'TURN_MENTOR_DENIED');
  }
  if (input.kind === 'resume') return stream(emit => runResumedTurn(deps.chat, { actorId, sessionId: input.sessionId,
    requestId: input.requestId, resumeOf: input.resumeOf }, emit));
  if (input.kind === 'report') {
    // A report hears when its page drops the stream (the user's stop, V2-7a); a chat runs to its end regardless.
    const gone = new AbortController();
    const report = { actorId, sessionId: input.sessionId, requestId: input.requestId, moduleId: input.moduleId,
      projectId: input.projectId, roundId: input.roundId, acceptedCredits: input.acceptedCredits };
    return stream(emit => runReportTurn(deps.chat, report, emit, gone.signal), () => gone.abort());
  }
  if (input.kind === 'jury') return stream(emit => runJuryStart(deps, actorId, input, emit));
  if (input.kind === 'minutes') return stream(emit => runMinutesTurn(deps.chat, { actorId, sessionId: input.sessionId,
    requestId: input.requestId }, emit));
  // Every kind from here on carries the user's own words.
  const chat = withContentScreen(deps.chat, deps.screen, { actorId, requestId: input.requestId, kind: input.kind,
    text: input.kind === 'compare' ? input.question : input.text, ...('images' in input && input.images ? { images: input.images } : {}) });
  if (input.kind === 'plan') return stream(emit => runPlanTurn(chat, { actorId, sessionId: input.sessionId, requestId: input.requestId,
    moduleId: input.moduleId, stepId: input.stepId, text: input.text }, emit));
  if (input.kind === 'compare') {
    const { sessionId, question, skill } = input;
    return stream(emit => runCompareTurn(chat, { actorId, sessionId, requestId: input.requestId, modelIds: input.modelIds,
      parts: () => loadCompareTurnParts({ admin: deps.chat.admin, user: deps.userClient(request), actorId }, { sessionId, question, skill }) }, emit));
  }
  if (input.kind === 'mentor') return stream(emit => runMentorTurn(chat, { ...(coach ? { coach } : {}), actorId, sessionId: input.sessionId,
    requestId: input.requestId, moduleId: input.moduleId, stepId: input.stepId, text: input.text, organizeAfter: input.organizeAfter,
    ...(input.answer ? { answer: input.answer } : {}), ...(input.researchRefreshId ? { researchRefreshId: input.researchRefreshId } : {}),
    ...(input.continueOf ? { continueOf: input.continueOf } : {}), ...(input.images ? { images: input.images } : {}) }, emit));
  const chosen = { ...(input.moduleId ? { moduleId: input.moduleId } : {}), ...(input.references ? { references: input.references } : {}) };
  return stream(emit => runChatTurn(chat, { actorId, sessionId: input.sessionId, requestId: input.requestId, text: input.text,
    ...(input.goal ? { goal: input.goal } : {}), ...(input.workItem ? { workItem: true } : {}), ...(Object.keys(chosen).length ? { chosen } : {}),
    ...(input.images ? { images: input.images } : {}), ...(input.continueOf ? { continueOf: input.continueOf } : {}) }, emit));
}
