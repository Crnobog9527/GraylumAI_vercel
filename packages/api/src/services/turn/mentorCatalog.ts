/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { catalogRead } from './settings/catalogCache';
import { swallow } from '../../lib/swallow';
import { MIN_MAX_TOKENS_WITH_THINKING } from '../../shared/modelReasoning';
import { PROFILE_INPUT_BYTES, PROFILE_MODEL } from './profileWriter';
import { memberLevelDenied } from '../skills/memberOnly';
import { resumeLimits, type ResumeRead } from './resume';
import type { SupabaseClient } from '@supabase/supabase-js';
import { assertSeparateSummaryModel, summaryPolicy } from '../artifacts/summaryPolicy';
import { readAdmissionConfiguration, readAdmissionModule } from './admission/admissionConfiguration';
import { readAdmissionSettings, type SettingsRead } from './admission/newWorkGate';
import { AGENT_TURN_REQUEST_FORMAT } from './provider/providerRequest';
import { readPurposeBudgets } from './settings/purposeBudgets';
import { rowFor } from './settings/settingsRows';
import { readOverdraftCredits } from './settings/overdraftSetting';
import type { PricingDeps } from './admission/pricingAdmission';
import { CORE_PATH_SETTING, coreSetting, HISTORY_ITEMS } from './chat';
import { actualPolicy, callCredits } from './policy';
import { leastCallUsd } from './provider/actualBound';
import { chatQuote, QuoteError, type ChatQuote } from './quote';
import { BENCHMARK_ROWS, mentorResearchBounds, planMentorResearch, type MentorResearch } from './tools/benchmark';
import { RESEARCH_INPUT_BYTES } from './tools/plan';

/*
 * CORE-PATH-V2 kind=mentor, before turn_open: everything the turn freezes comes from the catalog cache (plan 2.4). The mentor
 * model is the draft's module model (the client names the module; turn_open refuses any other), quoted for the agent-turn
 * request format; the organizer is the summary model (v3_summary_model_id, never the dialogue model), quoted for the attached
 * organizer use with its summary output limit. Model calls (plan 2.5.3, 3.1 budget <= 11 round trips): the mentor's reply, one
 * continuation after a read_skill_file (a free tool answered from the process cache, no row), and the organizer; an opening
 * cannot call tools, so it has no continuation (its fixed question's card is the host's, Owner 2026-11-27 option C).
 */
export const MENTOR_INPUT_BYTES = 90000, ORGANIZER_INPUT_BYTES = 112000;
export type MentorCatalog = {
  config: { enabled: boolean; stopLoss: Parameters<typeof actualPolicy>[0]['stopLoss'] };
  mentor: ChatQuote; writer?: ChatQuote; organizer: ChatQuote | null; brandIdentity: boolean;
  /** The admission settings read once, for the new-work gate (the one-switch pause and the message limit). */
  settings: SettingsRead;
  /** What the open asks the balance to cover (BILL-ACTUAL minCredits): a sentence or two of the reply; no start threshold. */
  startCredits: number;
  /** V2-5c: the benchmark tools this turn may use; null when it offers none. */
  research: MentorResearch | null;
  /** The overdraft this turn freezes (admin setting «每轮最多透支积分», overdraftSetting.ts). */
  overdraftCredits: number;
};

export class MentorCatalogError extends Error {
  constructor(readonly code: string) { super(code); }
}
const KNOWN = /^[A-Z][A-Z0-9_]{2,63}$/;

export async function mentorCatalog(admin: SupabaseClient,
  input: { actorId: string; moduleId: string; organize: boolean; research: boolean; pricing?: PricingDeps;
    /** The message carries images (turnImages.ts): the coach's quote needs the route's image allowance. */ image?: boolean })
  : Promise<MentorCatalog> {
  // Every setting from the admission configuration rows (one cached query), as chat.ts.
  const configuration = readAdmissionConfiguration(admin);
  const rows = await configuration;
  const core = rowFor(rows, CORE_PATH_SETTING);
  const config = coreSetting.safeParse(core.error ? null : core.data?.value);
  if (!config.success || !config.data.enabled) throw new MentorCatalogError('TURN_CORE_DISABLED');
  const [settings, budgets, module, profile] = await Promise.all([readAdmissionSettings(admin, configuration),
    readPurposeBudgets(admin, configuration), readAdmissionModule(admin, input.moduleId),
    input.organize ? swallow('turn_profile_catalog_unavailable', catalogRead(admin, 'models', 'mentor:' + PROFILE_MODEL,
      () => admin.from('ai_models').select('id').eq('model_id', PROFILE_MODEL).eq('is_active', 'true').maybeSingle()),
    null, { category: 'ai' }) : null]);
  if (module.error || module.data?.active !== true || typeof module.data.model_id !== 'string'
    || await memberLevelDenied(admin, input.actorId, module.data.required_member_level))
    throw new MentorCatalogError('TURN_MENTOR_DENIED');
  try {
    const quoteMentor = (inputBytes: number) => chatQuote(admin, { configuration: rows, modelId: module.data.model_id, inputBytes,
      deps: input.pricing, use: { phase: 'skill', requestFormat: AGENT_TURN_REQUEST_FORMAT, purpose: 'interactive' },
      ...(input.image ? { image: true } : {}) });
    let mentor = await quoteMentor(budgets?.interactive.inputBytes ?? MENTOR_INPUT_BYTES);
    // A turn with usable research may use the research ceiling (Owner 10-17, 10-27) and is quoted for it.
    const research = input.research ? await planMentorResearch({ admin, configuration, modelCalls: input.organize ? 4 : 3,
      modelMultiplier: mentor.multiplier }) : null;
    if (research && mentor.inputLimit < RESEARCH_INPUT_BYTES) mentor = await quoteMentor(RESEARCH_INPUT_BYTES);
    let organizer: ChatQuote | null = null;
    if (input.organize) {
      const summary = summaryPolicy(Object.fromEntries((rows.data ?? []).map(r => [r.key, r.value])), module.data.model_id);
      organizer = await chatQuote(admin, { configuration: rows, modelId: summary.modelId, inputBytes: budgets?.organize.inputBytes ?? ORGANIZER_INPUT_BYTES,
        deps: input.pricing, key: await mentor.credential(), use: { phase: 'attached_organizer', requestFormat: AGENT_TURN_REQUEST_FORMAT, purpose: 'organize',
          outputCap: summary.maxTokens } });
      assertSeparateSummaryModel(mentor.model, organizer.model);
    }
    // BILL-ACTUAL (Owner 12-08, 0554): no start threshold; the open asks for a sentence or two of the reply, and each call's begin
    // decides on its whole request.
    const startCredits = Math.max(1, callCredits(mentor.q, leastCallUsd(mentor.providerLimits, 0, mentor.pricing), mentor.multiplier));
    // Server binding only. A missing or unusable optional model cannot take the mentor offline.
    const profileId = profile && !profile.error ? profile.data?.id : null;
    const optional = typeof profileId === 'string' && input.research && input.organize
      ? await swallow('turn_profile_quote_unavailable', chatQuote(admin, {
        configuration: rows, modelId: profileId, inputBytes: PROFILE_INPUT_BYTES,
        key: await mentor.credential(), deps: input.pricing,
        use: { phase: 'ordinary', requestFormat: AGENT_TURN_REQUEST_FORMAT, purpose: 'interactive', outputCap: MIN_MAX_TOKENS_WITH_THINKING },
      }), null, { category: 'ai' }) : null;
    const writer = optional?.model === PROFILE_MODEL && optional.model !== mentor.model ? optional : undefined;
    return { config: config.data, mentor, writer, organizer, settings, brandIdentity: settings.ok ? settings.identityGuard ?? true : true,
      startCredits, research, overdraftCredits: readOverdraftCredits(rows) };
  } catch (error) {
    if (error instanceof QuoteError) throw new MentorCatalogError(error.code);
    const message = error instanceof Error ? error.message : '';
    throw new MentorCatalogError(KNOWN.test(message) ? message : 'TURN_QUOTE_UNAVAILABLE');
  }
}

/** The frozen numbers of one mentor turn (G_turn, U_turn, the call limits) and what turn_mentor_context checks. */
export function mentorPolicy(catalog: MentorCatalog,
  input: { coach?: { draftId: string; businessId: string; projectId: string; roundId: string; version: number };
    opening: boolean; stepId: string; moduleId: string; sourceChecked: boolean; sourceDrafts: readonly string[];
    preparedAt?: string; /** A resume: what the paused turn has left, and whether its first model call is replayed (resume.ts). */
    left?: ResumeRead['limits']; replayedModels?: number;
    /** BILL-ACTUAL: the turn whose reply stopped where the balance ran out, continued by this one. */ continueOf?: number }) {
  const { organizer, research } = catalog;
  const mentor = catalog.mentor;
  const freeTools = input.opening ? 0 : 1, paid = research ? mentorResearchBounds(research, mentor.multiplier) : [];
  const writer = input.opening || input.continueOf || input.left ? undefined : catalog.writer;
  const models = [mentor, ...(organizer ? [organizer] : []), ...(writer ? [writer] : [])];
  const full = { model: 1 + (research ? 1 : 0) + freeTools + (organizer ? 1 : 0), paidTools: research ? 1 : 0, freeTools, decisions: 0,
    ...(research ? { toolRows: BENCHMARK_ROWS } : {}) };
  // Paused at the organizer, the reply's calls are used up: the organizer is the turn's one model call left.
  const onlyOrganizer = Boolean(input.left && organizer && input.left.model <= 1);
  const left = input.left && !onlyOrganizer ? resumeLimits(full, input.left, organizer ? 1 : 0, input.replayedModels) : null;
  // A benchmark call settles in several rows: what is left of them is what it may still write (turn_resume_read counts rows).
  const resumedRows = left?.paidTools && research ? Math.min(BENCHMARK_ROWS, input.left!.paidTools) : 0;
  // turn_mentor_context reads its input from policy.mentor (the per-kind hook of turn_open).
  const priced = onlyOrganizer ? organizer! : mentor;
  return { ...actualPolicy({ q: mentor.q, multiplier: priced.multiplier, modelUpperUsd: priced.upperUsd,
    minCredits: catalog.startCredits, overdraftCredits: catalog.overdraftCredits, pricing: mentor.pricing,
    ...(input.continueOf ? { continueOf: input.continueOf } : {}),
    limits: onlyOrganizer ? { model: 1, paidTools: 0, freeTools: 0, decisions: 0 }
      : left ? { ...left, ...(resumedRows ? { toolRows: resumedRows } : {}) } : full,
    paidToolUpperUsd: onlyOrganizer ? [] : left ? paid.slice(0, resumedRows) : paid,
    otherCalls: !onlyOrganizer && organizer ? 1 : 0,
    stopLoss: catalog.config.stopLoss, historyItems: HISTORY_ITEMS, inputBytes: mentor.inputLimit,
    frozen: { modelId: mentor.modelId, model: mentor.model, ...(organizer ? { organizerModelId: organizer.modelId } : {}) } }),
  // V2-8: recovery prices a call whose cost is unknown with the model and price table frozen here, per model id.
  models: Object.fromEntries(models.map(q => [q.modelId, q.model])),
  pricings: Object.fromEntries(models.map(q => [q.modelId, q.pricing])),
  mentor: { ...(input.coach ? { coach: input.coach } : {}), moduleId: input.moduleId, stepId: input.stepId,
    sourceChecked: input.sourceChecked, sourceDrafts: input.sourceDrafts,
    ...(input.preparedAt ? { preparedAt: input.preparedAt } : {}) } };
}
