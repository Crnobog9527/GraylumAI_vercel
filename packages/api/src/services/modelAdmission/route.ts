/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { frozenReasoningFields, type ReasoningPolicy } from '../turn/admission/reasoningPolicy';
import { admitReasoning } from '../turn/admission/reasoningAdmission';
import { readPricingStates, type PricingDeps } from '../turn/admission/pricingAdmission';
import { routeLimits, type Row } from '../turn/quote';
import { PAYG_PROFILE_MAX_BYTES } from '../turn/admission/paygHostPolicy';
import { PURPOSE_OUTPUT_CAP } from '../turn/settings/purposeBudgets';
import { isOpenRouterEndpoint, resolveOpenAICompatibleEndpoint } from '../providerUtils';
import { readReasoningConfig } from '../../shared/modelReasoning';
import { createAdmissionPlan, type AdmissionPlan } from './plan';
import type { SendRoute } from './send';

/*
 * MODEL-ADMIT: what one model is measured on, from the same places a turn reads it: the route the administrator chose
 * (config.reasoning.route), its OpenRouter prices and limits through the turn's own routeLimits (stale snapshots renewed as for a
 * turn), the provider name from the stored catalog, and every reasoning setting the granted purposes use. A missing piece is a
 * plain refusal code (reasons.ts gives the Chinese text), never a guess.
 */
export type AdmissionRefusal = 'model_inactive' | 'not_openrouter' | 'no_route' | 'price_unavailable' | 'no_provider_name'
  | 'context_too_small' | 'reasoning_not_configured' | 'plan_failed';
export type AdmissionRoute = SendRoute & { endpointTag: string; outputLimit: number; reasoning: ReasoningPolicy[];
  matrixReasoning: ReasoningPolicy; plan: AdmissionPlan };

const TEMPLATE_AND_MARGIN = 8192;
const key = (policy: ReasoningPolicy) => JSON.stringify(frozenReasoningFields(policy));

export async function loadAdmissionRoute(admin: SupabaseClient, modelId: string, deps: PricingDeps = {})
  : Promise<{ ok: true; route: AdmissionRoute } | { ok: false; reason: AdmissionRefusal }> {
  const read = await admin.from('ai_models').select('id,model_id,provider,api_endpoint,is_active,max_tokens,config,updated_at')
    .eq('id', modelId).maybeSingle();
  if (read.error) throw new Error('MODEL_ADMISSION_MODEL_UNAVAILABLE');
  const row = read.data as (Row & { provider: string; api_endpoint: string | null }) | null;
  if (!row || String(row.is_active) !== 'true') return { ok: false, reason: 'model_inactive' };
  if (!isOpenRouterEndpoint(resolveOpenAICompatibleEndpoint(row.provider, row.api_endpoint) ?? ''))
    return { ok: false, reason: 'not_openrouter' };
  const config = readReasoningConfig(row.config);
  const tag = config.route;
  const endpoint = config.catalog?.endpoints.find(item => item.tag === tag);
  if (!tag || !endpoint || config.catalog?.model !== row.model_id) return { ok: false, reason: 'no_route' };
  if (!endpoint.providerName) return { ok: false, reason: 'no_provider_name' };
  let priced;
  try {
    const state = (await readPricingStates(admin, [{ modelId, model: row.model_id }], deps, false, [row])).get(modelId)!;
    priced = { ...routeLimits(state.row as Row, state.snapshot, tag), pricingHash: state.snapshot.pricingHash };
  } catch { return { ok: false, reason: 'price_unavailable' }; }
  const outputLimit = Math.min(PURPOSE_OUTPUT_CAP, endpoint.maxCompletionTokens ?? PURPOSE_OUTPUT_CAP);
  if (PAYG_PROFILE_MAX_BYTES + TEMPLATE_AND_MARGIN + outputLimit > priced.limits.contextTokens)
    return { ok: false, reason: 'context_too_small' };
  // Interactive is required (chat, mentor, report); review and writing are the Fusion calls' settings, measured when set.
  const reasoning: ReasoningPolicy[] = [];
  for (const purpose of ['interactive', 'review', 'writing'] as const) {
    let policy: ReasoningPolicy;
    try { policy = admitReasoning(row, purpose, tag, outputLimit); } catch {
      if (purpose === 'interactive') return { ok: false, reason: 'reasoning_not_configured' };
      continue;
    }
    if (!reasoning.some(item => key(item) === key(policy))) reasoning.push(policy);
  }
  // The ratio, cache and tool probes measure prompt tokens; they run without thinking unless the model cannot turn it off.
  const matrixReasoning: ReasoningPolicy = config.catalog?.reasoning?.mandatory ? reasoning[0]! : { parameter: 'none' };
  const base = { model: row.model_id, limits: priced.limits, providerName: endpoint.providerName };
  let plan: AdmissionPlan;
  try { plan = createAdmissionPlan(base, reasoning, matrixReasoning); } catch { return { ok: false, reason: 'plan_failed' }; }
  return { ok: true, route: { ...base, endpointTag: tag, pricingHash: priced.pricingHash, nominal: priced.nominal, outputLimit,
    reasoning, matrixReasoning, plan } };
}
