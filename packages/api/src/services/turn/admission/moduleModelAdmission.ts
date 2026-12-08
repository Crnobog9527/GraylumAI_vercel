/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { RUNTIME_PAYG_SETTING, CORE_PATH_SETTING } from '../settingKeys';
import { admittedOutputLimit } from './admissionLimits';
import { admitReasoning } from './reasoningAdmission';
import type { ReasoningPolicy } from './reasoningPolicy';
import { readAdmissionConfiguration, type ConfigurationRows } from './admissionConfiguration';
import { rowFor } from '../settings/settingsRows';
import { readPricingStates, type PricingDeps } from './pricingAdmission';
import { routeLimits, type Row } from '../quote';
import { stopLossSettings } from '../policy';
import { allowedProviders, chooseRoute, routeOutputCeiling, routeRefusalText, routeTakesTools, runtimePaygSettings, smallestCallUsd,
  type RouteChoice } from './routeAdmission';

/*
 * A module's model is what every mentor turn of that module is quoted with (mentorCatalog.ts: interactive reasoning, tools on every
 * call), and the model page shows the same verdict for every model. BILL-ACTUAL PR-4 (Owner 2026-12-08): the checks chatQuote runs,
 * without a billing profile: an active row, a route this workspace may use (routeAdmission.ts) that is priced and takes tools, the
 * model's interactive reasoning setting, and one smallest call (a one-word request and a sentence or two of answer) under the
 * stop-loss U_fast. turn_call_begin refuses a call whose least output does not fit (TURN_CALL_TOO_LARGE), so a model above it could
 * never answer. Replaces POSITIONING-FIX 12-07/12-08 (a profile for skill and the agent-turn format, a profile-sized bound).
 */
export const MODULE_MODEL_NOT_ADMITTED = '这个模型还没有通过对话准入，选了以后对话会失败。请换一个已准入的模型。';
export const MODULE_MODEL_OVER_STOP_LOSS = '这个模型最小一次调用的费用也超过了每次调用允许的上限，选了以后对话会失败。请换一个更便宜的模型。';

export type ModuleModelRefusal = 'model_inactive' | 'payg_disabled' | 'reasoning' | 'price_unavailable' | 'no_tools'
  | 'no_room' | 'over_stop_loss' | Extract<RouteChoice, { ok: false }>['reason'];
export type ModuleModelAdmission = { ok: true } | { ok: false; reason: ModuleModelRefusal; text: string };

const TEXT: Partial<Record<ModuleModelRefusal, string>> = {
  model_inactive: '这个模型没有启用。', payg_disabled: '按次计费没有打开，所有模型暂时都不能对话。',
  reasoning: '这个模型的思考设置缺失或不合法，请先在模型的思考设置里配好。',
  price_unavailable: '读不到这个模型在这条线路上的价格，请先刷新一次价格再试。',
  no_tools: '这个模型的线路不支持工具调用，定位导师的每次调用都要带工具，选了以后对话会失败。',
  no_room: '这个模型这条线路的上下文太短，放不下一次请求再加上回答，选了以后对话会失败。',
  over_stop_loss: MODULE_MODEL_OVER_STOP_LOSS,
};
const refuse = (reason: ModuleModelRefusal, text = TEXT[reason] ?? MODULE_MODEL_NOT_ADMITTED): ModuleModelAdmission =>
  ({ ok: false, reason, text });
/** The plain reason an administrator is shown for a refused module model. */
export const moduleModelRefusal = (admission: ModuleModelAdmission) => admission.ok ? '' : admission.text;
/** A refused module model, carrying the reason the administrator is shown. */
export class ModuleModelRefused extends Error {
  constructor(readonly text: string) { super('MODULE_MODEL_NOT_ADMITTED'); }
}
const stopLossOf = z.object({ stopLoss: stopLossSettings }).passthrough();

export type ModelRow = Row & { model_id: string; is_active?: unknown; max_tokens?: unknown; config: unknown };

/**
 * One model's verdict, from settings rows and a model row already read. `mentor`: for a module's mentor turns (tools on every call,
 * interactive reasoning). `any`: whether the model can be called at all, as the model page shows it and enabling a model requires
 * (no tools needed; the reasoning of its first configured use, interactive then organize, each still checked where it is used).
 */
export async function admitModel(admin: SupabaseClient, rows: ConfigurationRows, row: ModelRow, use: 'mentor' | 'any' = 'mentor',
  deps?: PricingDeps): Promise<ModuleModelAdmission> {
  if (String(row.is_active) !== 'true') return refuse('model_inactive');
  const payg = rowFor(rows, RUNTIME_PAYG_SETTING), parsed = runtimePaygSettings.safeParse(payg.error ? null : payg.data?.value);
  if (!parsed.success || !parsed.data.enabled) return refuse('payg_disabled');
  const allowed = allowedProviders(rows);
  if (!allowed) return refuse('providers_unset', routeRefusalText({ ok: false, reason: 'providers_unset', routes: [], allowed: [] }));
  let state;
  try { state = (await readPricingStates(admin, [{ modelId: row.id, model: row.model_id }], deps, false, [row])).get(row.id); }
  catch { state = undefined; }
  if (!state) return refuse('price_unavailable');
  const choice = chooseRoute(row.config, state.snapshot.endpoints.map(endpoint => endpoint.tag), allowed);
  if (!choice.ok) return refuse(choice.reason, routeRefusalText(choice));
  if (use === 'mentor' && !routeTakesTools(row.config, choice.tag)) return refuse('no_tools');
  let limits;
  try { limits = routeLimits(state.row as Row, state.snapshot, choice.tag).limits; }
  catch { return refuse('price_unavailable'); }
  const outputLimit = admittedOutputLimit(routeOutputCeiling(row.config, choice.tag, limits.contextTokens), row.max_tokens);
  if (!Number.isSafeInteger(outputLimit) || outputLimit < 1) return refuse('no_room');
  let reasoning: ReasoningPolicy;
  try { reasoning = admitReasoning(row, 'interactive', choice.tag, outputLimit); }
  catch {
    if (use === 'mentor') return refuse('reasoning');
    try { reasoning = admitReasoning(row, 'organize', choice.tag, outputLimit); }
    catch { return refuse('reasoning'); }
  }
  let smallest: number;
  try { smallest = smallestCallUsd(limits, reasoning, outputLimit); }
  catch { return refuse('price_unavailable'); }
  const core = rowFor(rows, CORE_PATH_SETTING), stopLoss = stopLossOf.safeParse(core.error ? null : core.data?.value);
  // Without a readable stop-loss no turn opens at all; the bound is checked again at every save of a new module model.
  if (stopLoss.success && smallest > stopLoss.data.stopLoss.uFastUsd) return refuse('over_stop_loss');
  return { ok: true };
}

export async function moduleModelAdmission(admin: SupabaseClient, modelId: string, deps?: PricingDeps): Promise<ModuleModelAdmission> {
  // The settings through admission's own reader (the same rows and cache a turn reads), the model row read fresh.
  const [row, rows] = await Promise.all([
    admin.from('ai_models').select('id,model_id,is_active,max_tokens,config,updated_at').eq('id', modelId).maybeSingle(),
    readAdmissionConfiguration(admin),
  ]);
  if (row.error || rows.error) throw new Error('MODULE_MODEL_ADMISSION_UNAVAILABLE');
  if (!row.data) return refuse('model_inactive');
  return admitModel(admin, rows, row.data as ModelRow, 'mentor', deps);
}
