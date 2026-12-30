/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { agentTurnBody, ASK_QUESTION_TOOL, INVALID_REPLY_NOTICE } from '../../shared/agentTurn';
import { effectiveReplyLocale } from '../../shared/replyLanguage';
import { openRouterAdapter } from './provider/openRouterAdapter';
import { agentTurnResult } from './agent/agentTurnResult';
import { assertRuntimeRequestCapacity } from './agent/context';
import { cardSources, groundedCardFallback, groundedCardTool, groundedCardToolBytes, groundedTurn,
  type CardSources } from './agent/groundedCard';
import { AGENT_TURN_REQUEST_FORMAT, openRouterRequestBody, type RequestContext } from './provider/providerRequest';
import { freezeSharedPromptCache } from './provider/promptCache';
import { replySettingInstructions } from './agent/replyLanguage';
import { runRuntime } from './agent/runner';
import { RESEARCH_REFRESH_NOTE } from './agent/hostTurn';
import { withResearchRefresh } from '../opc/researchRefresh';
import { canonicalAccount } from '../research/tools/accountLinks';
import type { SocialPlatform } from '../research/vendors/types';
import { carriesAccountLink, requiresBenchmarkResearch, researchInputHost } from './research/researchAdmissionGuard';
import { researchContextFrom, withResearchContext } from './research/researchHostContext';
import { skillFileToolBytes } from './skills/skillFile';
import type { PricingDeps } from './admission/pricingAdmission';
import { modelCall, TurnStop } from './call';
import { finishPreview, pausedCoach, storeMentorPause } from './coachPause';
import { currentCoach } from '../coachAccess';
import { CLOSES, GATE_CODES, noteUnsavedAnswer, type ChatDeps } from './chat';
import { turnDatabase, TurnDatabaseError, type CloseKind, type TurnClients } from './db';
import { continuationHistory, projectHistory, trimKeepingUserWords, turnSession } from './history';
import type { CounterStore } from './limiter';
import { mentorCatalog, MentorCatalogError, mentorPolicy } from './mentorCatalog';
import { TurnReplay, type ResumeRead } from './resume';
import { mentorHost, mentorOrganizerInput, mentorState, openingOrganizerOutput, resourcesOf } from './mentorContext';
import { answeredText, askedInStep, confirmationAsked, mentorAnsweredCard, mentorReplyBody, mentorTurnInput, profileLinksDeclined, userHasSpoken,
  type MentorAnswer } from './mentorInput';
import { auxiliaryText, callPolicy, runOrganizer } from './mentorAuxiliary';
import { canDraftProfile, profileBudget, profileDraft, PROFILE_INSTRUCTIONS, PROFILE_TOOL, PROFILE_TOOL_BYTES } from './profileWriter';
import { mentorSystem, mentorUserMessage, organizerInput, projectMentorHistory } from './mentorPrompt';
import { loadMentorSkill, mentorSkillAvailable, mentorSkillFileTool, mentorSkillSource, prepareMentorFiles, skillFileReserveBytes } from './mentorSkill';
import type { ChatQuote } from './quote';
import { retryStep, type StepEvent, type TurnEvent } from './sse';
import { METHOD_STEP_ID, withStepEvents } from './tools/announce';
import { savedSteps } from './tools/toolStage';
import { createRuntimeBudget } from './settings/budget';
import { BALANCE_CUT, BALANCE_CUT_FAILURE, CONTINUE_DENIED, CONTINUE_INSTRUCTION, REPLY_CUT, REPLY_CUT_FAILURE, shownSoFar } from './shownReply';
import { anySentence, asksForConfirmationCard, asksToReplyContinue, asksUserToCheckAccounts, dropsConfirmationReminder, replySentenceFilter,
  searchClaim, SEARCH_GOES_ON, SEARCH_PAUSED, UNVERIFIED_NOTED } from './confirmationReminder';
import { FIXED_QUESTION_NOTE, LATER_QUESTIONS_NOTE, fixedCardChoice, fixedQuestionCard, fixedQuestionFor, laterFixedQuestions,
  coachNotes, checkCoachCard, keywordCardHeld, organizerWrote } from './fixedQuestions';
import { benchmarkInput } from './benchmarkChecklist';
import { withConfirmedCopy } from './confirmedCopy';
import { withBenchmarkAnswer } from './benchmarkAnswer';
import { benchmarkReady, benchmarkToolBytes, turnBenchmarkTools, type BenchmarkDeps } from './tools/benchmark';
import { preparedResearch, type PreparedResearch } from './tools/benchmarkStore';
import { logSwallowed, swallow } from '../../lib/swallow';
import { markStage, noteStageTurn } from './stageTiming';
import { imageStopCode, turnImages, turnPhotos } from './turnImages';
/*
 * CORE-PATH-V2 kind=mentor (plan 2.7, 6.1 V2-5): one turn of the positioning mentor. Database work is turn_open (which also
 * reads the draft, checklist and Skill identity: turn_mentor_context), three writes per model call and turn_close (which also
 * applies the organizer's checklist patches: turn_mentor_apply). A normal turn has at most three model calls (the reply, one
 * continuation after read_skill_file, the organizer): 1 + 9 + 1 = 11 round trips (plan 3.1). The Skill text and files come from
 * the process cache by content hash. A profile draft shares the continuation slot with the file read.
 */
export type MentorDeps = {
  admin: SupabaseClient; clients: TurnClients; slots: CounterStore; transport?: typeof fetch; pricing?: PricingDeps;
  /** The one-switch pause and the runtime limits: the message before the turn opens, the call limit before each paid call. */
  newWork: ChatDeps['newWork'];
  /** Tests and the load-test stub only; production reads the admin Vault and calls the real suppliers. */
  research?: BenchmarkDeps;
};
export type MentorInput = { coach?: Parameters<typeof currentCoach>[2];
  actorId: string; sessionId: string; requestId: string; moduleId: string; stepId: string; text: string;
  organizeAfter: boolean; /** V2-5b: an answer to the card of the latest mentor reply of this step. */ answer?: MentorAnswer;
  /** V2-5c: the user pressed Refresh on one benchmark account. */ researchRefreshId?: string;
  /** The turn paused for credits this one continues, as read before it (resume.ts). */ resume?: { of: number; read: ResumeRead; originalId?: string };
  /** BILL-ACTUAL: the reply of this step cut where the balance ran out, continued by this turn ("充值后继续"). */ continueOf?: number;
  /** Owner 2026-12-15: the message's images, as a free chat's (turnImages.ts); not on an opening, summary or continuation. */ images?: string[] };
const MARKER_RESERVE_BYTES = 256;
/** Supplier time of a turn: its 300 s minus the reply and the organizer after the last lookup. */
const MENTOR_RESEARCH_MS = 200_000;
const sourceChecked = z.object({ allowed: z.boolean(), businessContext: z.unknown().optional(),
  sourceDrafts: z.array(z.string().uuid()).default([]) });
/** Conversations whose draft needs mentor_source_check: a hint per process, never a permission (turn_open enforces it). */
const SOURCE_DRAFTS = new Set<string>(), SOURCE_DRAFTS_KEPT = 5000;
export async function runMentorTurn(deps: MentorDeps, input: MentorInput, emit: (event: TurnEvent) => void): Promise<void> {
  const { admin } = deps, db = turnDatabase(deps.clients);
  const budget = createRuntimeBudget();
  let kind;
  try { kind = mentorTurnInput(input); } catch { return emit({ type: 'error', code: 'TURN_REQUEST_INVALID' }); }
  const { opening, summary, organize } = kind;
  // BILL-ACTUAL: a continuation is only itself (as chat.ts): the coach goes on from the cut reply (the history's last message) under
  // a fixed instruction that is never saved, in the same module and step; no card, research, organizer or answer. One model call.
  const extending = input.continueOf !== undefined;
  if (extending && (opening || summary || organize || input.answer || input.researchRefreshId || input.resume || input.images))
    return emit({ type: 'error', code: CONTINUE_DENIED });
  const images = turnImages(input.images);
  if (images === 'invalid' || (images && (opening || summary))) return emit({ type: 'error', code: 'TURN_IMAGE_INVALID' });
  let catalog;
  try { catalog = await mentorCatalog(admin, { actorId: input.actorId, moduleId: input.moduleId, organize,
    research: (!input.coach || !!input.coach.phase) && !opening && !summary && !extending, pricing: deps.pricing, image: Boolean(images) }); }
  catch (error) { return emit({ type: 'error', code: error instanceof MentorCatalogError ? error.code : 'TURN_QUOTE_UNAVAILABLE' }); }
  markStage('catalog');
  const { mentor, organizer, research } = catalog;
  if (images && !images.fits(mentor.imageInput)) return emit({ type: 'error', code: 'TURN_IMAGE_INVALID' });
  // The administrator's pause and the message limit, before anything is frozen (as chat.ts).
  const admitted = await deps.newWork.message(input.actorId, Promise.resolve(catalog.settings));
  markStage('gate');
  if (!admitted.ok) return emit({ type: 'error', code: GATE_CODES[admitted.reason] });
  // The product limit is 8000 characters (as the old mentor request); the model's input budget is in bytes, checked apart.
  if (input.text.length > 8000 || Buffer.byteLength(input.text) > mentor.inputLimit)
    return emit({ type: 'error', code: 'TURN_INPUT_TOO_LARGE' });
  if (input.researchRefreshId && (opening || summary)) return emit({ type: 'error', code: 'TURN_REQUEST_INVALID' });
  if (input.researchRefreshId && !benchmarkReady(research, ['benchmark_fetch'])) return emit({ type: 'error', code: 'RESEARCH_TOOLS_UNAVAILABLE' });
  // A pasted profile link asks for a check: refused before any charge when the check cannot run (as the old admission).
  const linkTurn = !opening && !summary && carriesAccountLink(input.text);
  if (linkTurn && !benchmarkReady(research, ['benchmark_fetch'])) return emit({ type: 'error', code: 'RESEARCH_TOOLS_LINK_UNAVAILABLE' });
  // 1. The whole source and evidence chain, for a draft that has one, before anything is frozen; refused here, nothing was charged.
  // turn_open refuses such a draft unless this ran, so the hint only saves that first refused open.
  const sourceCheck = async () => {
    const { data, error } = await deps.clients.read.rpc('mentor_source_check', { p_actor_id: input.actorId, p_session_id: input.sessionId });
    if (error) throw new Error('TURN_OPEN_FAILED');
    return sourceChecked.parse(data);
  };
  // A resume keeps to what the paused turn has left and replays its receipts: the reply survives a pause at the organizer.
  const resume = input.resume?.read;
  const replay = resume ? new TurnReplay(resume.calls) : undefined;
  let checked: z.infer<typeof sourceChecked> | undefined;
  // 2. Open: freeze, read the draft and its checklist in the same transaction.
  const openTurn = () => db.open({ actorId: input.actorId, sessionId: input.sessionId, requestId: input.requestId, kind: 'mentor',
    ...(input.resume ? { resumeOf: input.resume.of } : {}),
    policy: mentorPolicy(catalog, { ...(resume ? { left: resume.limits, replayedModels: replay?.replayedModels ?? 0 } : {}), opening,
      stepId: input.stepId, moduleId: input.moduleId, sourceChecked: checked !== undefined,
      sourceDrafts: checked?.sourceDrafts ?? [], ...(typeof flowRaw?.preparedAt === 'string' ? { preparedAt: flowRaw.preparedAt } : {}),
      ...(extending ? { continueOf: input.continueOf } : {}) }) });
  let opened, flow: PreparedResearch | undefined, flowRaw: Record<string, unknown> | undefined;
  // A turn the benchmark flow may run in: one read gets the check and the flow's state together (plan 3.1).
  const prepare = async () => {
    const { data, error } = await deps.clients.read.rpc('mentor_turn_prepare', { p_actor_id: input.actorId, p_session_id: input.sessionId,
      p_research: research !== null, p_refresh: input.researchRefreshId ?? null });
    if (error) throw new Error('TURN_OPEN_FAILED');
    flowRaw = data as Record<string, unknown>;
    checked = flowRaw.source ? sourceChecked.parse(flowRaw.source) : undefined;
    flow = research && checked?.allowed !== false ? preparedResearch.parse(flowRaw) : undefined;
    if (flow && replay) flow.unapplied.push(...preparedResearch.shape.unapplied.parse(replay.benchmarkBatches(resume?.input)));
    return !(input.researchRefreshId && checked?.allowed !== false && (!flow?.refresh || flow.refresh.used));
  };
  try {
    const fresh = !opening && !summary;
    if (fresh && !await prepare()) return emit({ type: 'error', code: 'TURN_REFRESH_INVALID' });
    if (!fresh && SOURCE_DRAFTS.has(input.sessionId)) checked = await sourceCheck();
    if (checked?.allowed === false) return emit({ type: 'error', code: 'TURN_MENTOR_DENIED' });
    try { opened = await openTurn(); }
    catch (error) {
      if (!(error instanceof TurnDatabaseError)) throw error;
      // A turn closed since the read: read again, once. The next stale read is refused like a busy session.
      if (error.code === 'TURN_PREPARE_STALE' && fresh) {
        if (!await prepare()) return emit({ type: 'error', code: 'TURN_REFRESH_INVALID' });
        if ((checked as typeof checked | undefined)?.allowed === false) return emit({ type: 'error', code: 'TURN_MENTOR_DENIED' });
        opened = await openTurn();
      } else {
        if (error.code !== 'TURN_SOURCE_CHECK_REQUIRED' || checked) throw error;
        if (SOURCE_DRAFTS.size >= SOURCE_DRAFTS_KEPT) SOURCE_DRAFTS.clear();
        SOURCE_DRAFTS.add(input.sessionId);
        checked = await sourceCheck();
        if (!checked.allowed) return emit({ type: 'error', code: 'TURN_MENTOR_DENIED' });
        opened = await openTurn();
      }
    }
  } catch (error) { return emit({ type: 'error', code: error instanceof TurnDatabaseError ? error.code : 'TURN_OPEN_FAILED' }); }
  markStage('open');
  noteStageTurn(opened.turnId);
  emit({ type: 'opened', turnId: opened.turnId, reservedCredits: opened.reservedCredits, replay: opened.replay,
    ...((opened.kindContext as { fallbackEligible?: boolean } | null)?.fallbackEligible ? { fallbackEligible: true } : {}) });
  if (opened.replay) return emit({ type: 'error', code: 'TURN_REQUEST_REPLAYED', turnId: opened.turnId });
  const photos = turnPhotos(images, { admin, actorId: input.actorId, sessionId: input.sessionId, turnId: opened.turnId }); // Kept if messageKept.
  let seq = 0, messageKept = false, shownText = '', notes = false;
  // The steps the reply showed (the step's method, a source read, a search; the latest state of each), kept at the close so a reload shows them
  // again (TURN-STEPS, as a chat turn does). Every step event of this turn goes through emitStep.
  const stepLog = new Map<string, StepEvent>();
  const emitStep = (event: TurnEvent) => { if (event.type === 'step') stepLog.set(event.id, event); emit(event); };
  const callDeps = (q: ChatQuote, time = budget) => ({ db, slots: deps.slots, actorId: input.actorId, turnId: opened.turnId, nextSeq: () => ++seq,
    // Not through emitStep: the retry line is display only and never saved with the reply.
    onRetry: retryStep(emit), adapter: openRouterAdapter({ allowAgentTools: true, credential: q.credential, transport: deps.transport, budget: time }),
    // BILL-ACTUAL (0554): every model call of the turn (reply and organizer) is priced on its own request.
    actual: true });
  const close = (kind: CloseKind, extra: { messages?: Array<{ role: 'user' | 'assistant'; content: string }>; delivered?: boolean;
    refundAll?: boolean; failureCode?: string; kindResult?: Record<string, unknown> } = {}) =>
    db.close({ actorId: input.actorId, turnId: opened.turnId, kind, messages: extra.messages ?? [], delivered: extra.delivered ?? false,
      refundAll: extra.refundAll, kindResult: extra.kindResult, failureCode: extra.failureCode && input.coach && input.resume?.originalId && !extra.delivered
        ? extra.failureCode + ':' + input.resume.originalId : extra.failureCode ?? null });
  let stopped: TurnStop | undefined, replyStreamed = false;
  // Saves what the user was shown of a reply that was cut off (shownReply.ts); null when nothing was shown.
  let saveShown: ((failureCode?: string) => Promise<Awaited<ReturnType<typeof close>> | null>) | undefined;
  const keep = (error: unknown) => { if (error instanceof TurnStop) stopped = error; throw error; };
  // The pause and the call limits again before each paid call (the old path's call gate): nothing is written or sent.
  const callGate = async () => {
    const gate = await deps.newWork.calls(input.actorId, 1, 'bill2.v2');
    if (!gate.ok) throw new TurnStop(GATE_CODES[gate.reason]);
  };
  let benchmark: ReturnType<typeof turnBenchmarkTools> | undefined;
  try {
    // 3. The draft state, the Skill text of this step (cached by content hash) and the host state of this turn.
    const state = mentorState(opened.kindContext, input.stepId);
    const ctx = state.context;
    // A different tab may save between admission and the atomic carry. Close the successor with the same frozen reply.
    if (input.coach && resume && ctx.mode === 'mentor' && ctx.draftId === input.coach.draftId && ctx.roundId === input.coach.roundId
      && ctx.projectId === input.coach.projectId && !currentCoach(ctx, input.stepId, input.coach)) {
      await swallow('coach_carry_close_failed', finishPreview(db, input.actorId, opened.turnId, pausedCoach.parse(resume.input)), null);
      return emit({ type: 'error', code: 'TURN_MENTOR_DENIED', turnId: opened.turnId });
    }
    if (input.coach && (!currentCoach(ctx, input.stepId, input.coach)
      || (opening && askedInStep(opened.history, input.stepId, ctx.roundId, () => true)))) throw new Error('TURN_MENTOR_DENIED');
    if (checked?.businessContext) (ctx.work as Record<string, unknown>).businessContext = checked.businessContext;
    const skillId = { moduleId: ctx.moduleId, skillId: ctx.skillId, revisionId: ctx.revisionId, packageHash: ctx.packageHash };
    // This step's method is read from the package before every model call, so the page is told: one `load_skill` step named by
    // the step title (never a path or id) that a later `read_skill_file` of the same turn updates in place (METHOD_STEP_ID).
    const methodName = ctx.steps.find(item => item.id === input.stepId)?.title.trim() || undefined;
    const methodStep = (phase: 'running' | 'done' | 'failed') => { try { emitStep({ type: 'step', id: METHOD_STEP_ID, tool: 'load_skill', state: phase,
      ...(methodName ? { label: methodName } : {}) }); } catch { /* display only */ } };
    methodStep('running');
    type Bound = ReturnType<typeof mentorSkillSource>;
    let loadedSkill: Awaited<ReturnType<typeof loadMentorSkill>>, source: Bound['source'], binding: Bound['binding'];
    try {
      if (!await mentorSkillAvailable(admin, skillId)) throw new Error('TURN_SKILL_UNAVAILABLE');
      ({ source, binding } = mentorSkillSource(admin, { actorId: input.actorId, moduleId: ctx.moduleId, skillId: ctx.skillId,
        revisionId: ctx.revisionId, packageHash: ctx.packageHash }));
      loadedSkill = await loadMentorSkill(source, binding, resourcesOf(state, input.stepId), mentor.inputLimit);
    } catch (error) { methodStep('failed'); throw error; }
    methodStep('done');
    const skill = loadedSkill;
    // Everything later steps may read, prepared now: no database read between model calls.
    const prepared = await prepareMentorFiles(source, binding, Boolean(organizer));
    const answered = input.answer ? mentorAnsweredCard(opened.history, input.stepId, input.answer, opened.turnId) : undefined;
    if (input.coach && answered) checkCoachCard(opened.history, ctx.roundId, answered.card, state.information[input.stepId]?.values);
    const words = extending ? CONTINUE_INSTRUCTION : answeredText(input.text, answered);
    /** The user's message a delivered close saves before the reply; a continuation saves its reply alone. */
    const said = extending ? [] : [{ role: 'user' as const, content: images ? images.mark(words) : words }];
    let host = mentorHost(state, input.stepId, { opening, summary, updatedFieldIds: kind.updatedFieldIds });
    // Only a benchmark turn needs its tools. A continuation finishes the cut reply without tools.
    const benchmarkStep = !opening && !summary && !extending && requiresBenchmarkResearch(host);
    if (benchmarkStep && !benchmarkReady(research)) throw new TurnStop('RESEARCH_TOOLS_UNAVAILABLE');
    if (flow?.refresh && input.researchRefreshId) {
      const account = canonicalAccount(flow.refresh.platform as SocialPlatform, flow.refresh.account);
      if (!account) throw new TurnStop('TURN_CALL_DENIED');
      host = withResearchRefresh(host, { refreshId: input.researchRefreshId, platform: flow.refresh.platform as SocialPlatform, account,
        note: RESEARCH_REFRESH_NOTE });
    }
    // A card the coach proposed on any step is confirmed on the page: its confirmation id must reach the next turn whatever the
    // step is, or the coach says it never got the confirmation and proposes the card again (round 10, a finished positioning).
    const hasCards = Array.isArray(flowRaw?.cards) && flowRaw.cards.length > 0;
    if (flow && flowRaw && (benchmarkStep || linkTurn || input.researchRefreshId || hasCards)) {
      const known = flow.cardDiscoveries;
      host = withResearchContext(researchInputHost(host, true)!, await researchContextFrom({ cards: flowRaw.cards, benchmarks: flowRaw.benchmarks,
        shortfall: flowRaw.shortfall ?? null, discoveryOf: async card => known[card] ?? null }));
    }
    const system = mentorSystem({ skillText: skill.text, skillEntryChars: skill.entryChars, brandIdentity: catalog.brandIdentity,
      mode: ctx.mode, host, skillFile: !extending, summary,
      replyRule: replySettingInstructions(effectiveReplyLocale(opened.replyLanguage)) });
    // The coach alone learns that this step's confirmation card was already asked for (the organizer reads the plain host).
    const asked = !summary && host.confirmation?.stepReady === true && confirmationAsked(opened.history, input.stepId, ctx.roundId);
    // The conversation's first opening (the user has said nothing yet) shows no card (MASTER_PLAN §3 item 1).
    const firstOpening = opening && !userHasSpoken(opened.history);
    // Owner 2026-11-27 option C: the host's fixed question of this turn, whose card the host shows (fixedQuestions.ts).
    const pick = { host, history: opened.history, roundId: ctx.roundId, locale: effectiveReplyLocale(opened.replyLanguage), firstOpening,
      workspace: !!input.coach, summary, mode: ctx.mode, words: opening ? '' : words };
    const chosen = extending ? null : fixedQuestionFor(pick), later = extending ? [] : laterFixedQuestions(pick);
    const title = (fieldId: string) => host.checklist.find(step => step.id === host.stepId)?.fields.find(f => f.id === fieldId)?.title;
    const userMessage = mentorUserMessage(images ? images.mark(words) : words, state.scopeMaterial, { ...host, ...(asked ? { confirmationAsked: true } : {}),
      ...(chosen ? { fixedQuestion: { question: chosen.question, note: FIXED_QUESTION_NOTE } } : {}),
      ...(later.length ? { laterQuestions: { note: LATER_QUESTIONS_NOTE,
        questions: later.map(q => ({ field: title(q.fixed.fieldId) || q.fixed.fieldId, question: q.question })) } } : {}) });
    // 4. History: newest that fits what the budget leaves after the system message, the tools, the current message and the
    // continuation reserve. The three cache breakpoints (mentorPrompt.ts): SKILL.md end, system end, last plain history.
    // The continuation reserve: the largest prepared file as the tool result is embedded in the request (twice JSON-escaped).
    // A continuation may call no tool (it only finishes the cut text: tool_choice none, as an opening), so it keeps no room for a
    // card or a file's result: under a large Skill and a 90000-byte model bound those reserves left no room for the cut reply, and
    // the coach went on blind (#2116 round 8, step 16). The file tool's definition stays: it marks the request as an Agent turn.
    const eligible = (!input.coach || input.coach.phase === 'strategy') && !extending && canDraftProfile(host);
    const writer = eligible ? catalog.writer : undefined;
    const toolBytes = extending ? skillFileToolBytes()
      : (summary ? 0 : groundedCardToolBytes()) + skillFileToolBytes() + skillFileReserveBytes(prepared, binding);
    const required = Buffer.byteLength(system.instructions) + Buffer.byteLength(userMessage) + toolBytes + MARKER_RESERVE_BYTES + 8192;
    // The tools come with room for one result; without it a benchmark or link turn is refused, any other goes on without them.
    const researchBytes = research ? benchmarkToolBytes(research) : 0;
    const researchFits = research !== null && flow !== undefined && required + researchBytes <= mentor.inputLimit;
    if (research && !researchFits && (benchmarkStep || linkTurn || input.researchRefreshId))
      throw new TurnStop(benchmarkStep ? 'RESEARCH_TOOLS_CONTEXT_CAPACITY' : 'RESEARCH_TOOLS_LINK_CONTEXT_CAPACITY');
    const room = mentor.inputLimit - required - (researchFits ? researchBytes : 0);
    const draft = eligible && (writer || replay) && room >= PROFILE_TOOL_BYTES ? profileDraft() : null;
    const left = room - (draft ? PROFILE_TOOL_BYTES : 0);
    // The user's own words are kept longest: older coach replies are cut to their ending before any answer drops out (history.ts).
    // A continuation always sends the end of the cut reply it goes on from (cut to its ending when longer than the room).
    const projected = projectHistory(projectMentorHistory(opened.history));
    const history = extending ? continuationHistory(projected, Math.max(left, 0), trimKeepingUserWords)
      : trimKeepingUserWords(projected, Math.max(left, 0));
    // A continuation that cannot carry any of the cut reply would only ask the coach to go on from text it never sees: refused
    // before anything is sent, the turn refunded.
    if (extending && history[history.length - 1]?.role !== 'assistant') throw new TurnStop('TURN_INPUT_TOO_LARGE');
    const promptCache = system.prefixChars > 0 ? freezeSharedPromptCache({ real: true, model: mentor.model,
      cacheWriteUsdPerMillion: mentor.providerLimits.cacheWriteUsdPerMillion, instructions: system.instructions,
      prefixChars: system.prefixChars, historyMarker: !opening }) : undefined;
    let sources: CardSources = cardSources(words, history);
    // This turn's discovery round goes on in the next reply, which the page sends by itself (discovery.ts, research_continue).
    let continuing = false;
    // The keyword card waits for the question which kind of account to learn from (Owner 2026-11-28, J).
    const keywordsHeld = keywordCardHeld({ host, history: opened.history, roundId: ctx.roundId, mode: ctx.mode });
    // A step summary is offered no question card (as the old path's admission removed it), not only told not to show one.
    benchmark = researchFits ? turnBenchmarkTools({ manualContinuation: !!input.coach, research: research!, prepared: flow!, deps: deps.research,
      ...(input.researchRefreshId ? { refreshId: input.researchRefreshId } : {}), admin, slots: deps.slots,
      calls: { db, actorId: input.actorId, turnId: opened.turnId, nextSeq: () => ++seq }, actorId: input.actorId, sessionId: input.sessionId,
      requestId: input.resume?.originalId ?? input.requestId, executionId: input.requestId, paused: resume?.input,
      text: benchmarkInput(host, words), deadline: Date.now() + MENTOR_RESEARCH_MS,
      emit: event => { if (event.type === 'research_continue') continuing = true; emit(event); },
      ...(keywordsHeld ? { keywordsHeld } : {}),
      ...(profileLinksDeclined([...opened.history.filter(m => m.role === 'user').map(m => m.content), words], carriesAccountLink)
        ? { linksDeclined: true } : {}),
      callGate: async subcalls => { const gate = await deps.newWork.calls(input.actorId, subcalls, 'bill2.v2');
        if (!gate.ok) throw new TurnStop(GATE_CODES[gate.reason]); }, onStop: stop => { stopped = stop; } }) : undefined;
    // Each tool but the question card tells the page when it starts and ends (a `step` event); the benchmark tools keep their own stop handling.
    const cardTools = input.coach || summary || extending ? [] : [groundedCardTool(() => sources, { opening, firstOpening })];
    const tools = withStepEvents([...cardTools, mentorSkillFileTool(prepared, binding), ...benchmark?.tools ?? []],
      emitStep, new Map(), undefined, methodName, METHOD_STEP_ID);
    if (draft) tools.push(draft.tool);
    const context: RequestContext = { providerRequestFormat: AGENT_TURN_REQUEST_FORMAT, tools: tools.map(t => t.name), network: 'deny',
      reasoning: mentor.reasoning, hostTurnContext: { opening, ...(extending ? { continuation: true } : {}) }, ...(promptCache ? { promptCache } : {}),
      ...(organizer ? { attachedOrganizer: { reasoning: organizer.reasoning } } : {}) };
    // 5. The mentor's reply (and its continuation after one Skill file). A choice card ends the turn.
    let text = '', toolCalled = false, cardMessage: string | null | undefined;
    // Asked once already, a sentence asking again for the confirmation card is dropped before it is shown (confirmationReminder.ts);
    // Resume instructions must agree with the client. Save the same text that was streamed.
    const dropping = dropsConfirmationReminder(asked, words);
    // Once a reply of the step asked the user to open the benchmark accounts and check them, it is not asked again (pay4 seq 28-32).
    const checkAsked = askedInStep(opened.history, input.stepId, ctx.roundId, message => anySentence(message, asksUserToCheckAccounts));
    const reminder = replySentenceFilter(() => dropping || continuing || checkAsked,
      sentence => (dropping && asksForConfirmationCard(sentence)) || (continuing && (asksToReplyContinue(sentence)
        || (!!input.coach && searchClaim(sentence))))
        || (checkAsked && asksUserToCheckAccounts(sentence)));
    saveShown = async (failureCode = REPLY_CUT_FAILURE) => {
      // The prose of the call that was cut, in the reply's own envelope; no card (the user never saw one) and no checklist write
      // (the organizer never read this reply). What the turn's research found is saved as on any other close.
      const shown = shownSoFar(shownText), made = benchmark?.journal();
      return shown ? close('completed', { delivered: true, failureCode,
        messages: [...said, { role: 'assistant', content: mentorReplyBody(agentTurnResult(shown, shown, false).body, input.stepId, ctx.roundId) }],
        ...(made || stepLog.size ? { kindResult: { ...(made ? { research: made } : {}),
          ...(stepLog.size ? { steps: savedSteps(stepLog.values()) } : {}) } } : {}) }) : null;
    };
    const output = await runRuntime({
      model: mentor.model, instructions: system.instructions, input: userMessage, session: turnSession(history),
      maxOutputTokens: mentor.outputLimit, maxTurns: opening || extending ? 1 : benchmark ? 3 : 2, reasoning: mentor.reasoning, tools, stream: true,
      allowEmptyResult: true, firstToolCallOnly: true, stopAtToolNames: [ASK_QUESTION_TOOL, ...(draft ? [PROFILE_TOOL] : [])],
      selectHistory: async (items, incoming) => { sources = cardSources(words, items); return [...items, ...images ? images.attach(incoming) : incoming]; },
      onText: delta => { text += delta; const show = reminder.push(delta); shownText += show; if (show) emit({ type: 'text', delta: show }); },
      exchange: async (_sequence, body, onChunk) => {
        text = ''; shownText = ''; reminder.reset(); cardMessage = undefined;
        const request = openRouterRequestBody(body, { context, policy: callPolicy(mentor) as never, phase: 'ordinary', primaryDialogue: true });
        try { assertRuntimeRequestCapacity(request, mentor.inputLimit + (images?.bytes ?? 0)); }
        catch { stopped = new TurnStop('TURN_INPUT_TOO_LARGE'); throw stopped; }
        const stored = replay?.model();
        if (!stored) await callGate().catch(keep);
        return (stored ? Promise.resolve(stored) : modelCall(callDeps(mentor), mentor, request, onChunk,
          // The reply may stop where the balance ends (BILL-ACTUAL); the organizer after it starts only when it can finish.
          { cuttable: true })).then(response => {
          const message = JSON.parse(response)?.choices?.[0]?.message, call = message?.tool_calls?.[0];
          toolCalled = Boolean(message?.tool_calls?.length);
          if (call?.function?.name === ASK_QUESTION_TOOL) cardMessage = groundedCardFallback(call.function.arguments);
          return response;
        }, keep);
      },
    });
    const tail = reminder.flush();
    shownText += tail;
    if (tail) emit({ type: 'text', delta: tail });
    // Only legacy clients automatically continue. Keep the saved reply consistent with what was streamed.
    if ((continuing && input.coach) || ((continuing || checkAsked) && !shownText.trim() && text.trim())) {
      const copy = continuing ? (input.coach ? SEARCH_PAUSED : SEARCH_GOES_ON) : UNVERIFIED_NOTED;
      const delta = (shownText.trim() ? '\n\n' : '') + copy[effectiveReplyLocale(opened.replyLanguage)];
      shownText += delta; emit({ type: 'text', delta });
    }
    // A reply that was nothing but the request again keeps it (no empty reply); otherwise what was shown is the reply. Without a
    // tool call the saved body is read from `output` (agentTurnResult), so it is the shown text too (review of #2059: a reload and
    // the organizer saw the dropped request again); a tool call's output is the tool's result and stays as it is.
    const filtered = (dropping || continuing || checkAsked) && shownText.trim() ? shownText : null;
    if (filtered) text = filtered;
    // A neutral card keeps the coach's short prose before it; a comparison card with separate prose is refused (groundedCard.ts).
    let turn = groundedTurn(text, filtered && !toolCalled ? filtered : output, toolCalled, cardMessage);
    let drafted = false;
    if (draft) {
      // Share the first continuation slot, keeping the organizer and retry budget intact. Recovery only replays.
      const copy = await draft.answer({ host, information: state.information, projected, words }, async inputText => {
        if (!writer) return '';
        const rule = replySettingInstructions(effectiveReplyLocale(opened.replyLanguage));
        return auxiliaryText({ catalog: writer, gate: callGate, input: inputText,
          deps: { ...callDeps(writer, profileBudget(budget)), onRetry: undefined },
          context: { providerRequestFormat: AGENT_TURN_REQUEST_FORMAT, tools: [], network: 'deny', reasoning: writer.reasoning },
        }, PROFILE_INSTRUCTIONS + '\n' + rule, 'ordinary').catch(error => {
          if (!(error instanceof TurnDatabaseError && error.code === 'TURN_MODEL_METERING_BLOCKED')) throw error;
          // The blocked begin inserted no row. Leave that sequence for the organizer, and use coach copy.
          seq--;
          return '';
        });
      }, emit, seq === 1 && shownText.length <= 15_900 && budget.remainingWork() >= 105_000, replay);
      if (copy) {
        drafted = true;
        const delta = (shownText.trim() ? '\n\n' : '') + copy;
        emit({ type: 'text', delta });
        shownText += delta;
        turn = agentTurnResult('', shownText, false);
      }
    }
    // Nothing to show (no prose, no card): nothing was delivered, the user pays nothing.
    if (!turn.card && turn.message === INVALID_REPLY_NOTICE) throw new TurnStop('TURN_CALL_DENIED');
    // 6. The organizer: the checklist patches of this turn, applied by turn_close. A failed organizer call never takes the
    // delivered reply back; its result is then empty (recorded as invalid_output, as the old path recorded a lost organizer).
    let organized: unknown = null, captureInput: unknown, copyWarning = '';
    if (organizer) {
      notes = true;
      if (input.coach) emit({ type: 'step', tool: 'other', id: 'notes', state: 'running' });
      const capture = mentorOrganizerInput(state, host, words, answered);
      captureInput = capture.value;
      try { organized = await runOrganizer({ catalog: organizer, context, deps: callDeps(organizer), gate: callGate,
        template: prepared.organizerTemplate, opening, input: organizerInput(capture.text, turn.body) });
        if (opening) organized = openingOrganizerOutput(organized); }
      catch (error) {
        // A deletion ends the turn; a credit pause keeps it waiting (not closed, so a resume can still organize this reply); the
        // stop-loss closes it failed with everything refunded (ENGINEERING 5).
        if (error instanceof TurnStop && (error.code === 'TURN_TOMBSTONED' || error.code === 'TURN_PAUSED_FOR_CREDITS'
          || error.code === 'STOP_LOSS_REACHED')) throw error;
        logSwallowed('turn_mentor_organizer_failed', error, { category: 'ai' });
      }
      organized = withConfirmedCopy(withBenchmarkAnswer(organized, { answered, words, stepId: input.stepId }), words,
        state.information, warning => { copyWarning = warning; });
      if (input.coach) organized = coachNotes(organized, input.stepId, answered, input.coach.upstream);
      if (copyWarning) {
        const message = turn.message + '\n\n' + copyWarning;
        turn = { ...turn, message, body: agentTurnBody(message, null), card: null };
      }
    }
    // The organizer reads the coach's words before the host adds its fixed card.
    const shown = turn.card || copyWarning ? null : fixedCardChoice({ chosen, later, reply: turn.message,
      written: fieldId => Boolean(organizer) && organizerWrote(organized, input.stepId, fieldId) });
    if (shown && !drafted) {
      const card = fixedQuestionCard(shown, turn.message);
      turn = { ...turn, body: agentTurnBody(turn.message, card), card };
    }
    // 7. Close: settle once, save both messages, apply the checklist patches in the same transaction. A source withdrawn during
    // this turn keeps the reply but writes nothing to the checklist (the check turn_close made on the old chain); a failed read
    // counts as withdrawn.
    const rechecked = organizer && checked
      ? await swallow('turn_mentor_source_check_failed', sourceCheck(), { allowed: false, sourceDrafts: [] }, { category: 'ai' }) : null;
    const scopeDenied = rechecked !== null && !rechecked.allowed;
    const researchMade = benchmark?.journal();
    markStage('model');
    // From here the reply has been streamed in full; only the closing write can still fail (noteUnsavedAnswer).
    replyStreamed = true;
    const closed = await close('completed', { delivered: true,
      messages: [...said, { role: 'assistant', content: mentorReplyBody(turn.body, input.stepId, ctx.roundId) }],
      ...(organizer || researchMade || stepLog.size ? { kindResult: { ...(organizer ? { roundId: ctx.roundId, revisionId: ctx.revisionId,
        versions: state.versions, organizerInput: captureInput, output: organized, ...(scopeDenied ? { scopeDenied } : {}) } : {}),
        ...(researchMade ? { research: researchMade } : {}), ...(stepLog.size ? { steps: savedSteps(stepLog.values()) } : {}) } } : {}) });
    markStage('close');
    if (closed.closeKind === 'erased') return emit({ type: 'error', code: 'TURN_TOMBSTONED', turnId: opened.turnId });
    messageKept = true; await photos.pending;
    emit({ type: 'result', turnId: opened.turnId, body: turn.body, chargedCredits: closed.chargedCredits, settlement: closed.settlement,
      ...(closed.kindResult ? { kindResult: closed.kindResult } : {}) });
  } catch (error) {
    const code = imageStopCode(images, stopped ? stopped.code : error instanceof TurnStop ? error.code : error instanceof TurnDatabaseError
      ? error.code : error instanceof Error && /^TURN_[A-Z_]+$/.test(error.message) ? error.message : 'TURN_FAILED');
    if (code === 'TURN_PAUSED_FOR_CREDITS') {
      if (await storeMentorPause(db, input, opened.turnId, shownText, notes, benchmark?.checkpoint()))
        return emit({ type: 'error', code: 'TURN_RESUME_INPUT_LOST', turnId: opened.turnId });
    } else {
      // The reply's call broke off after the user was shown part of it: that part is saved and the turn closes as delivered
      // (shownReply.ts). A save that fails falls through to the close below.
      if (code === 'TURN_CALL_UNKNOWN' && saveShown) {
        const kept = await swallow('turn_reply_cut_save_failed', saveShown(), null, { category: 'ai' });
        messageKept = Boolean(kept && kept.closeKind !== 'erased');
        if (kept) return emit({ type: 'error', code: kept.closeKind === 'erased' ? 'TURN_TOMBSTONED' : REPLY_CUT, turnId: opened.turnId });
      }
      // BILL-ACTUAL (Owner 12-08): the reply stopped where the balance ran out. What was shown is saved and charged by its receipt; after
      // a top-up the user goes on with a next message (the cut reply is in the step's history). Nothing shown: nothing charged.
      if (code === BALANCE_CUT) {
        const kept = saveShown ? await swallow('turn_balance_cut_save_failed', saveShown(BALANCE_CUT_FAILURE), null, { category: 'ai' }) : null;
        messageKept = Boolean(kept && kept.closeKind !== 'erased');
        if (kept) return emit({ type: 'error', code: kept.closeKind === 'erased' ? 'TURN_TOMBSTONED' : BALANCE_CUT, turnId: opened.turnId });
        const made = benchmark?.undelivered();
        await swallow('turn_close_failed', close('failed', { refundAll: true, failureCode: 'turn_balance_empty',
          ...(made ? { kindResult: { research: made } } : {}) }), undefined, { category: 'ai' });
        return emit({ type: 'error', code: 'TURN_INSUFFICIENT_CREDITS', turnId: opened.turnId });
      }
      const plan = CLOSES[code] ?? { kind: 'failed' as const, refundAll: true };
      if (replyStreamed) noteUnsavedAnswer('mentor', opened.turnId, code);
      // A close that fails here is left to recovery (the turn stays open, its freeze kept); logged, never thrown at the client.
      const made = benchmark?.undelivered();
      await swallow('turn_close_failed', close(plan.kind, { refundAll: plan.refundAll, failureCode: code.toLowerCase(),
        ...(made ? { kindResult: { research: made } } : {}) }), undefined,
        { category: 'ai' });
    }
    emit({ type: 'error', code, turnId: opened.turnId });
  } finally { await photos.settle(messageKept); }
}
