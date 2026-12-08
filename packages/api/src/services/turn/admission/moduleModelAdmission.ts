/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { RUNTIME_PAYG_SETTING } from '../settingKeys';
import { AGENT_TURN_REQUEST_FORMAT } from '../provider/providerRequest';
import { admittedOutputLimit } from './admissionLimits';
import { isAdmittedRoute, matchedProfile, paygProductionSettings } from './paygHostPolicy';
import { admitReasoning } from './reasoningAdmission';
import { readAdmissionConfiguration } from './admissionConfiguration';
import { rowFor } from '../settings/settingsRows';
import { readPricingStates, type PricingDeps } from './pricingAdmission';
import { profilePromptLimits, routeLimits, type Row } from '../quote';
import { openRouterBound } from '../provider/openRouterPolicy';
import { stopLossSettings } from '../policy';
import { CORE_PATH_SETTING } from '../settingKeys';
import { z } from 'zod';

/*
 * POSITIONING-FIX 2026-12-07: a module's model is what every mentor turn of that module is quoted with (mentorCatalog.ts, phase
 * skill, agent-turn format, interactive reasoning). A model without a billing profile for that use refuses every turn
 * (TURN_MODEL_NOT_ADMITTED), so the administrator may not save it on a module. The same checks as chatQuote, without the price:
 * an active model row, a profile on an approved route covering skill and the agent-turn format, the model's interactive reasoning
 * setting, and a reasoning variant and output limit of that profile that cover it.
 * POSITIONING-FIX 2026-12-08: and, from the model's price snapshot, that one call's bound (the hold a turn opens with) is within the
 * stop-loss U_fast: a model above it refuses every turn at open (TURN_STOP_LOSS_CONFIG), as Opus 5.5 did on a context-window bound.
 */
export const MODULE_MODEL_NOT_ADMITTED = '这个模型还没有通过对话准入，选了以后对话会失败。请换一个已准入的模型。';
export const MODULE_MODEL_OVER_STOP_LOSS = '这个模型单次调用的最高费用超过了每次对话允许预留的上限，选了以后对话会失败。请换一个更便宜的模型。';

export type ModuleModelAdmission = { ok: true }
  | { ok: false; reason: 'model_inactive' | 'payg_disabled' | 'no_profile' | 'reasoning' | 'price_unavailable' | 'over_stop_loss' };
/** The plain reason an administrator is shown for a refused module model. */
export const moduleModelRefusal = (admission: ModuleModelAdmission) =>
  !admission.ok && admission.reason === 'over_stop_loss' ? MODULE_MODEL_OVER_STOP_LOSS : MODULE_MODEL_NOT_ADMITTED;
const stopLossOf = z.object({ stopLoss: stopLossSettings }).passthrough();

export async function moduleModelAdmission(admin: SupabaseClient, modelId: string, deps?: PricingDeps): Promise<ModuleModelAdmission> {
  // The settings through admission's own reader (the same rows and cache a turn reads), the model row read fresh.
  const [row, rows] = await Promise.all([
    admin.from('ai_models').select('id,model_id,is_active,max_tokens,config,updated_at').eq('id', modelId).maybeSingle(),
    readAdmissionConfiguration(admin),
  ]);
  const setting = rowFor(rows, RUNTIME_PAYG_SETTING);
  if (row.error || setting.error) throw new Error('MODULE_MODEL_ADMISSION_UNAVAILABLE');
  if (!row.data || String(row.data.is_active) !== 'true') return { ok: false, reason: 'model_inactive' };
  const parsed = paygProductionSettings.safeParse(setting.data?.value);
  if (!parsed.success || !parsed.data.enabled) return { ok: false, reason: 'payg_disabled' };
  const model = String(row.data.model_id);
  const candidate = parsed.data.profiles.find(p => p.model === model && isAdmittedRoute(p.model, p.endpointTag));
  if (!candidate) return { ok: false, reason: 'no_profile' };
  const outputLimit = admittedOutputLimit(candidate.outputLimit, row.data.max_tokens);
  let reasoning;
  try { reasoning = admitReasoning(row.data, 'interactive', candidate.endpointTag, outputLimit); }
  catch { return { ok: false, reason: 'reasoning' }; }
  const profile = matchedProfile(parsed.data.profiles,
    { modelId, model, protocol: 'openrouter-chat-v1', providerLimits: { providerSlug: candidate.endpointTag, contextTokens: Infinity } } as never,
    [{ modelId, phase: 'skill', outputLimit, requestFormat: AGENT_TURN_REQUEST_FORMAT, reasoning }]);
  if (!profile) return { ok: false, reason: 'no_profile' };
  // The bound a mentor turn holds per call (chatQuote): the route's frozen prices, this profile's prompt ceiling, this output limit.
  let upperUsd: number;
  try {
    const states = await readPricingStates(admin, [{ modelId, model }], deps, false, [row.data]);
    const state = states.get(modelId)!;
    const { limits } = routeLimits(state.row as Row, state.snapshot, candidate.endpointTag);
    upperUsd = Number(openRouterBound(profilePromptLimits(limits, profile.maxBytes), outputLimit).upperUsd);
  } catch { return { ok: false, reason: 'price_unavailable' }; }
  const core = rowFor(rows, CORE_PATH_SETTING), stopLoss = stopLossOf.safeParse(core.error ? null : core.data?.value);
  // Without a readable stop-loss no turn opens at all; the bound is checked again at every save of a new module model.
  if (stopLoss.success && upperUsd > stopLoss.data.stopLoss.uFastUsd) return { ok: false, reason: 'over_stop_loss' };
  return { ok: true };
}
