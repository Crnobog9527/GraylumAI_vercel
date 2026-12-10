/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { pageSettingsRows, queryCatalogRead } from './catalogCache';
import { FUSION_SETTINGS_KEY } from '../../fusion/settings';
import { FUSION_COMPARE_SETTING } from '../../membershipEntitlementConfig';
import { CORE_PATH_SETTING } from '../settingKeys';
import { rowFor, type ConfigurationRows } from './settingsRows';
import { PAYG_HOST_SETTING, readPaygHostPolicies } from '../admission/paygHostPolicy';
import { admitReasoning } from '../admission/reasoningAdmission';
import { FREE_CHAT_REQUEST_FORMAT } from '../provider/providerRequest';
import { StagingAccessError } from './stagingErrors';
import type { StagingPolicy } from './stagingPolicy';
import { admissionDeadline, admittedOutputLimit } from '../admission/admissionLimits';

/**
 * Free chat uses the first offered model by default, so the administrator's default
 * (`primary_model_id`) is moved to the front. Order is presentation only: admission
 * still decides every request, so an unreadable or unknown setting keeps the original order.
 */
/** DB-PERF PR-3: the settings the model list needs (default model, per-call billing), read once for the whole list. */
export const MODEL_CHOICE_SETTING_KEYS = ['primary_model_id', PAYG_HOST_SETTING, CORE_PATH_SETTING, FUSION_SETTINGS_KEY, FUSION_COMPARE_SETTING];

export async function readModelChoiceSettings(admin: SupabaseClient): Promise<ConfigurationRows> {
  const keys = MODEL_CHOICE_SETTING_KEYS;
  const page = pageSettingsRows(admin, keys);
  if (page) return page;
  try {
    return await queryCatalogRead(admin, 'settings', 'picker-settings', () => admin.from('system_settings').select('key,value').in('key', keys));
  }
  catch (error) { return { data: null, error }; }
}

export async function defaultModelFirst<T extends { id: string }>(admin: SupabaseClient, models: readonly T[],
  settings?: Promise<ConfigurationRows>): Promise<T[]> {
  const setting = settings ? rowFor(await settings, 'primary_model_id')
    : await admin.from('system_settings').select('value').eq('key', 'primary_model_id').maybeSingle();
  const primaryId = !setting.error && typeof setting.data?.value === 'string' ? setting.data.value : undefined;
  return [...models].sort((a, b) => Number(b.id === primaryId) - Number(a.id === primaryId));
}

type ModelRow = { id: string; name: string; model_id: string; max_tokens?: unknown; config?: unknown };

/**
 * Staging free chat offers only models a new free-chat turn can be admitted with: the same
 * interactive reasoning and per-call billing profile checks admission runs (ordinary purpose,
 * free-chat request format, admission's output ceiling and deadline). Admission still rechecks
 * every request; this only hides models certain to be refused (e.g. one without a billing
 * profile). With per-call billing
 * off or its setting unreadable nothing is hidden, and admission reports the real reason.
 */
export async function freeChatModels(admin: SupabaseClient, window: StagingPolicy, rows: readonly ModelRow[],
  env: Record<string, string | undefined> = process.env,
  settings: Promise<ConfigurationRows> = readModelChoiceSettings(admin)): Promise<Array<{ id: string; name: string }>> {
  const offered: Array<{ id: string; name: string }> = [];
  const deadline = admissionDeadline(window.expiresAt);
  for (const row of rows) {
    const policy = window.callPolicies.find(p => p.modelId === row.id && p.model === row.model_id);
    if (!policy?.providerLimits) continue;
    try {
      const outputLimit = admittedOutputLimit(policy.outputLimit, row.max_tokens);
      if (!Number.isSafeInteger(outputLimit) || outputLimit < 1) continue;
      const reasoning = admitReasoning(row, 'interactive', policy.providerLimits.providerSlug, outputLimit);
      const admitted = await readPaygHostPolicies(admin, window, [policy],
        [{ modelId: row.id, phase: 'ordinary', outputLimit, requestFormat: FREE_CHAT_REQUEST_FORMAT, reasoning }], env, deadline, settings);
      if (!admitted) return rows.map(({ id, name }) => ({ id, name }));
    } catch (cause) {
      if (cause instanceof StagingAccessError && cause.reason === 'RUNTIME_PAYG_CONFIG_UNAVAILABLE')
        return rows.map(({ id, name }) => ({ id, name }));
      continue;
    }
    offered.push({ id: row.id, name: row.name });
  }
  return offered;
}
