/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { openRouterBound, openRouterCallBound } from './provider/openRouterPolicy';
import { paygCallQuote, type PaygCallQuote } from './admission/paygPolicy';
import { PURPOSE_OUTPUT_CAP } from './provider/responseCapacity';
import { readMultiplierSnapshot } from '../billingUnit';
import { reasoningPurpose, type FusionPhase } from '../fusion/models';
import { openRouterAccount } from '../models/openRouterKey';
import { isPlainOpenRouterModel } from '../openRouterSearch';
import { readAdmissionModel, type ConfigurationRows } from './admission/admissionConfiguration';
import { rowFor } from './settings/settingsRows';
import { admittedOutputLimit } from './admission/admissionLimits';
import { allowedProviders, chooseRoute, REQUEST_RULES, ROUTE_ADMISSION_VERSION, routeOutputCeiling, runtimePaygSettings }
  from './admission/routeAdmission';
import { readPricingStates, type PricingDeps } from './admission/pricingAdmission';
import { admitReasoning } from './admission/reasoningAdmission';
import type { ReasoningPolicy } from './admission/reasoningPolicy';
import { TurnStop, type ModelCall } from './call';
import { modelConcurrency, QuoteError, routeLimits, RUNTIME_PAYG_SETTING, type Row } from './quote';

/*
 * CORE-PATH-V2 V2-7b: the quote of one compare column, review seat or summary on the turn path, as chatQuote (2.8): runtime_payg
 * on, the model's stored OpenRouter price snapshot, q and m from the billing unit. BILL-ACTUAL PR-4: the model is admitted as every
 * other (admission/routeAdmission.ts: active, an allowed priced route, valid reasoning for this Fusion purpose), without a billing
 * profile. Built-in search models are refused (FUSION-REVIEW §4.1). The platform key is read once per turn
 * (fresh, OR-1) by the caller and passed in.
 */
export type FusionQuote = ModelCall & {
  model: string; q: string; phase: FusionPhase; outputLimit: number; reasoning: ReasoningPolicy;
  /** What fusionRequestBody needs of the frozen call policy. */
  policy: { model: string; providerLimits: ModelCall['identity']['providerLimits']; outputLimit: number };
  /** The per-request rules (REQUEST_RULES): one call's bound is measured on its exact body (fusionCall). */
  profile: Omit<PaygCallQuote, 'bytes' | 'promptTokensUpper' | 'messages' | 'tools' | 'schemaBytes' | 'image'>
    & { maxBytes: number; maxMessages: number; maxSchemaBytes: number };
};

/** One call of a quote, bounded on its exact request body as the old per-run admission did (runtimePaygCall): the prompt is
 * at most body bytes + template + margin tokens, so U_i is the price of that prompt and the output limit, not of the whole
 * context window. The adapter recomputes the same bound from the same body and refuses any other (BILL2_PROVIDER_QUOTE_CONFLICT). */
export function fusionCall(quote: FusionQuote, body: string): ModelCall {
  const parsed = JSON.parse(body) as { messages?: unknown[]; response_format?: unknown; tools?: unknown[] };
  const bytes = Buffer.byteLength(body);
  const messages = Array.isArray(parsed.messages) ? parsed.messages.length : 0;
  const schemaBytes = parsed.response_format === undefined ? 0 : Buffer.byteLength(JSON.stringify(parsed.response_format));
  const { maxBytes, maxMessages, maxSchemaBytes, ...identity } = quote.profile;
  if (bytes > maxBytes || messages < 1 || messages > maxMessages || schemaBytes > maxSchemaBytes || parsed.tools?.length)
    throw new TurnStop('TURN_INPUT_TOO_LARGE');
  const payg = paygCallQuote.parse({ ...identity, bytes, promptTokensUpper: bytes + identity.templateTokens + identity.marginTokens,
    messages, tools: 0, schemaBytes });
  // A compare column or jury call is sent with its whole output (never shortened, buildCompareColumns' rule): a body that leaves the
  // route's context too little room for it is too large an input for this model (compare lists it as such), not a provider error.
  if (payg.promptTokensUpper + quote.outputLimit > quote.policy.providerLimits!.contextTokens) throw new TurnStop('TURN_INPUT_TOO_LARGE');
  const upperUsd = openRouterCallBound(quote.policy.providerLimits!, quote.outputLimit, payg.promptTokensUpper).upperUsd;
  return { ...quote, upperUsd, identity: { ...quote.identity, upperUsd, payg } as ModelCall['identity'] };
}

export async function fusionQuote(admin: SupabaseClient, input: { configuration: ConfigurationRows; modelId: string; phase: FusionPhase;
  outputTokens: number; key: string; deps?: PricingDeps }): Promise<FusionQuote> {
  // From the admission configuration rows (one cached query for every setting), as chatQuote.
  const setting = rowFor(input.configuration, RUNTIME_PAYG_SETTING);
  const parsed = runtimePaygSettings.safeParse(setting.error ? null : setting.data?.value);
  if (!parsed.success || !parsed.data.enabled) throw new QuoteError('TURN_PAYG_DISABLED');
  const allowed = allowedProviders(input.configuration);
  if (!allowed) throw new QuoteError('TURN_MODEL_NOT_ADMITTED');

  const row = await readAdmissionModel(admin, input.modelId);
  if (row.error || !row.data || row.data.is_active !== 'true') throw new QuoteError('TURN_MODEL_NOT_ADMITTED');
  const model = row.data.model_id as string;
  if (!isPlainOpenRouterModel(model)) throw new QuoteError('TURN_MODEL_NOT_ADMITTED');

  let states;
  try { states = await readPricingStates(admin, [{ modelId: input.modelId, model }], input.deps, false, [row.data]); }
  catch { throw new QuoteError('TURN_PRICE_UNAVAILABLE'); }
  const state = states.get(input.modelId);
  if (!state) throw new QuoteError('TURN_PRICE_UNAVAILABLE');
  const choice = chooseRoute(row.data.config, state.snapshot.endpoints.map(endpoint => endpoint.tag), allowed);
  if (!choice.ok) throw new QuoteError('TURN_MODEL_NOT_ADMITTED');
  const { limits, nominal } = routeLimits(state.row as Row, state.snapshot, choice.tag);
  const outputLimit = Math.min(input.outputTokens,
    admittedOutputLimit(routeOutputCeiling(row.data.config, choice.tag, limits.contextTokens), row.data.max_tokens), PURPOSE_OUTPUT_CAP);
  if (!Number.isSafeInteger(outputLimit) || outputLimit < 1) throw new QuoteError('TURN_MODEL_NOT_ADMITTED');
  const reasoning = admitReasoning(row.data, reasoningPurpose(input.phase), limits.providerSlug, outputLimit);
  const upperUsd = openRouterBound(limits, outputLimit).upperUsd;

  let unit;
  try { unit = await readMultiplierSnapshot(admin, [input.modelId], undefined, { models: [row.data] }); }
  catch { throw new QuoteError('TURN_BILLING_UNIT_UNAVAILABLE'); }
  const multiplier = unit.models[input.modelId]?.multiplier;
  if (!multiplier) throw new QuoteError('TURN_BILLING_UNIT_UNAVAILABLE');
  return {
    modelId: input.modelId, model, q: unit.creditsPerUsd, multiplier, upperUsd, pricing: nominal, phase: input.phase,
    identity: { provider: 'openrouter', account: openRouterAccount(input.key), model, protocol: 'openrouter-chat-v1',
      providerLimits: limits, outputLimit, upperUsd },
    policy: { model, providerLimits: limits, outputLimit }, outputLimit, reasoning, concurrency: modelConcurrency(parsed.data, model),
    profile: { policyId: RUNTIME_PAYG_SETTING, policyVersion: parsed.data.policyVersion, profileVersion: ROUTE_ADMISSION_VERSION,
      evidenceVersion: ROUTE_ADMISSION_VERSION, pricingHash: state.snapshot.pricingHash, endpointTag: choice.tag,
      nominalPricing: nominal, ...REQUEST_RULES },
  };
}
