/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { RUNTIME_PAYG_SETTING } from '../settingKeys';
import { AGENT_TURN_REQUEST_FORMAT } from '../provider/providerRequest';
import { admittedOutputLimit } from './admissionLimits';
import { isAdmittedRoute, matchedProfile, paygProductionSettings } from './paygHostPolicy';
import { admitReasoning } from './reasoningAdmission';
import { readAdmissionConfiguration } from './admissionConfiguration';
import { rowFor } from '../settings/settingsRows';

/*
 * POSITIONING-FIX 2026-12-07: a module's model is what every mentor turn of that module is quoted with (mentorCatalog.ts, phase
 * skill, agent-turn format, interactive reasoning). A model without a billing profile for that use refuses every turn
 * (TURN_MODEL_NOT_ADMITTED), so the administrator may not save it on a module. The same checks as chatQuote, without the price:
 * an active model row, a profile on an approved route covering skill and the agent-turn format, the model's interactive reasoning
 * setting, and a reasoning variant and output limit of that profile that cover it. The context-window check needs the live price
 * table and stays with the turn.
 */
export const MODULE_MODEL_NOT_ADMITTED = '这个模型还没有通过对话准入，选了以后对话会失败。请换一个已准入的模型。';

export type ModuleModelAdmission = { ok: true } | { ok: false; reason: 'model_inactive' | 'payg_disabled' | 'no_profile' | 'reasoning' };

export async function moduleModelAdmission(admin: SupabaseClient, modelId: string): Promise<ModuleModelAdmission> {
  // The settings through admission's own reader (the same rows and cache a turn reads), the model row read fresh.
  const [row, rows] = await Promise.all([
    admin.from('ai_models').select('id,model_id,is_active,max_tokens,config').eq('id', modelId).maybeSingle(),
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
  return profile ? { ok: true } : { ok: false, reason: 'no_profile' };
}
