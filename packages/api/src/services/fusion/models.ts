/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { RUNTIME_MODEL_COLUMNS, runtimeModelOption, type RuntimeModelRow } from '../models/runtimeEligibility';
import { openRouterAccount, readOpenRouterKeyOrUnset } from '../models/openRouterKey';
import type { z } from 'zod';
import type { frozenCallPolicy } from '../turn/provider/frozenRun';
import { PURPOSE_OUTPUT_CAP } from '../turn/provider/responseCapacity';
import { isPlainOpenRouterModel } from '../openRouterSearch';
import { pageSettingsRows } from '../turn/settings/catalogCache';
import { PAYG_HOST_SETTING, PAYG_PRODUCTION_SETTING, readPaygHostPolicies } from '../turn/admission/paygHostPolicy';
import { readPaygPolicies } from '../turn/settings/realHost';
import { admitReasoning } from '../turn/admission/reasoningAdmission';
import type { ReasoningPolicy } from '../turn/admission/reasoningPolicy';
import type { StagingPolicy } from '../turn/settings/stagingPolicy';

/** Fusion review calls: streamed, JSON-schema output, no tools, web plugin explicitly off. */
export const FUSION_REQUEST_FORMAT = 'fusion-json-v1-stream';
/** Compare columns: streamed plain-text answers (the user's own request, no response schema), no tools, web plugin off. */
export const FUSION_COMPARE_REQUEST_FORMAT = 'fusion-text-v1-stream';
export type FusionPhase = 'fusion_review' | 'fusion_summary' | 'fusion_compare';
export const fusionRequestFormat = (phase: FusionPhase) => phase === 'fusion_compare' ? FUSION_COMPARE_REQUEST_FORMAT : FUSION_REQUEST_FORMAT;
/** Reasoning purpose of a phase (admin setting per model): compare answers are ordinary conversation answers. */
export const reasoningPurpose = (phase: FusionPhase) => phase === 'fusion_review' ? 'review' : phase === 'fusion_summary' ? 'writing' : 'interactive';
export type FusionModelRow = RuntimeModelRow & { provider: string; is_active: string; input_limit: number; max_tokens: number };
/** Includes the endpoint; the OpenRouter key is the platform secret (OR-1), checked here only and never returned. */
export const FUSION_MODEL_COLUMNS = RUNTIME_MODEL_COLUMNS;
type CallPolicy = z.infer<typeof frozenCallPolicy>;
/** The host profile entry, before admission freezes its current prices (freezeStagingPaygPricing). */
type HostPolicy = NonNullable<Awaited<ReturnType<typeof readPaygHostPolicies>>>[number];
export type AdmittedFusionModel = { quote: CallPolicy; policy: HostPolicy; outputLimit: number; reasoning: ReasoningPolicy };

/** One model for one Fusion purpose, against the staging window and the per-call billing profile.
 * A purpose without a profile entry, reasoning setting or quote is refused explicitly; nothing
 * falls back to another model or to ordinary chat settings. Built-in search models are refused
 * (FUSION-REVIEW §4.1), here and again on every request. */
export async function admitFusionModel(db: SupabaseClient, window: StagingPolicy, row: FusionModelRow,
  phase: FusionPhase, outputTokens: number, deadline: string, env: Record<string, string | undefined> = process.env,
  knownKey?: string | null,
): Promise<AdmittedFusionModel> {
  if (row.is_active !== 'true' || !['openrouter', 'openai', 'anthropic'].includes(row.provider)) {
    throw new Error('FUSION_MODEL_UNAVAILABLE');
  }
  if (!isPlainOpenRouterModel(row.model_id)) throw new Error('FUSION_MODEL_SEARCH_DENIED');
  // The stored transport must be able to dispatch (key, OpenRouter endpoint, id, limits, reasoning config),
  // and the key must be the one the window's quote is bound to, as stagingTransport checks at dispatch:
  // otherwise credits would be held for calls that can never be sent (#954 review).
  // Admission creates the runs and credit holds that dispatch (a fresh read) will check: read fresh here too, so a
  // cleared or replaced key is refused now instead of after holds were created. A caller that checks many models
  // without creating anything (the settings listing and save) reads once and passes it: string = the key, null = none.
  const key = knownKey === undefined ? await readOpenRouterKeyOrUnset(db, { fresh: true }) : knownKey ?? undefined;
  if (!runtimeModelOption(row, 'organizer', key !== undefined).available) throw new Error('FUSION_MODEL_UNAVAILABLE');
  const quote = window.callPolicies.find(policy => policy.modelId === row.id);
  if (quote && quote.account !== openRouterAccount(key ?? '')) {
    throw new Error('FUSION_MODEL_ADMISSION_REQUIRED');
  }
  if (!quote || quote.model !== row.model_id || !quote.providerLimits
    || !Number.isSafeInteger(row.input_limit) || row.input_limit < quote.providerLimits.contextTokens
    || !Number.isSafeInteger(row.max_tokens) || row.max_tokens < 1) throw new Error('FUSION_MODEL_ADMISSION_REQUIRED');
  const outputLimit = Math.min(outputTokens, row.max_tokens, quote.outputLimit, PURPOSE_OUTPUT_CAP);
  const reasoning = admitReasoning(row, reasoningPurpose(phase), quote.providerLimits.providerSlug, outputLimit);
  const page = pageSettingsRows(db, [window.mode === 'production' ? PAYG_PRODUCTION_SETTING : PAYG_HOST_SETTING]);
  const policies = await readPaygPolicies(window)(db, window, [quote], [{ modelId: row.id, phase, outputLimit, reasoning,
    requestFormat: fusionRequestFormat(phase) }], env, deadline, page);
  if (!policies?.[0]) throw new Error('FUSION_PAYG_REQUIRED');
  return { quote, policy: policies[0], outputLimit, reasoning };
}
