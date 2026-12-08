/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { ADMISSION_RUN_REFERENCE_PREFIX, paygProductionSettings, profileForModel } from '../turn/admission/paygHostPolicy';
import { moduleModelAdmission } from '../turn/admission/moduleModelAdmission';
import { RUNTIME_PAYG_SETTING } from '../turn/settingKeys';
import { decimal } from '../turn/provider/decimal';
import { money } from './plan';
import { reasonText } from './reasons';
import { readAdmissionConfig, readRuns, readSetting } from './state';

/** MODEL-ADMIT: what the admin model page shows per model: its profile and purposes, whether a mentor turn would be admitted
 * now (the module check, which also sees a changed reasoning setting), the running measurement and the last result. */
export type ModelAdmissionView = {
  modelId: string;
  profile: { endpointTag: string; purposes: string[]; source: 'run' | 'earlier'; borrowed: boolean } | null;
  usableForChat: boolean;
  last: { status: 'passed' | 'failed' | 'cancelled'; reason: string | null; spentUsd: string; unknownCostSamples: number;
    finishedAt: string } | null;
};

export async function admissionStatus(admin: SupabaseClient) {
  const [models, setting, runs, config] = await Promise.all([
    admin.from('ai_models').select('id,model_id,is_active').order('created_at', { ascending: true }),
    readSetting(admin, RUNTIME_PAYG_SETTING),
    readRuns(admin), readAdmissionConfig(admin),
  ]);
  if (models.error) throw new Error('MODEL_ADMISSION_STATUS_UNAVAILABLE');
  const parsed = paygProductionSettings.safeParse(setting?.value);
  const profiles = parsed.success ? parsed.data.profiles : [];
  const rows = (models.data ?? []) as Array<{ id: string; model_id: string; is_active: unknown }>;
  const views: ModelAdmissionView[] = await Promise.all(rows.map(async row => {
    const profile = profileForModel(profiles, row.model_id);
    const usable = String(row.is_active) === 'true' && profile
      ? await moduleModelAdmission(admin, row.id).then(result => result.ok, () => false) : false;
    const last = runs.state.last[row.id];
    return { modelId: row.id, usableForChat: usable,
      profile: profile ? { endpointTag: profile.endpointTag, purposes: [...profile.purposes], borrowed: Boolean(profile.evidenceSource),
        source: profile.evidence.reference.startsWith(ADMISSION_RUN_REFERENCE_PREFIX) ? 'run' : 'earlier' } : null,
      last: last ? { status: last.status, reason: last.status === 'passed' ? null : reasonText(last.reason), spentUsd: last.spentUsd,
        unknownCostSamples: last.unknownCostSamples, finishedAt: last.finishedAt } : null };
  }));
  const active = runs.state.active;
  let spent = 0n;
  for (const result of Object.values(active?.results ?? {})) if (result.state !== 'sent' && result.costUsd) spent += decimal(result.costUsd);
  return {
    enabled: Boolean(config?.enabled), maxRunUsd: config?.maxRunUsd ?? null, paygEnabled: parsed.success && parsed.data.enabled,
    models: views,
    active: active ? { runId: active.id, modelId: active.modelId, done: Object.keys(active.results).length, total: active.samples,
      spentUsd: money(spent), capUsd: active.capUsd, cancelling: active.cancelling, startedAt: active.startedAt } : null,
  };
}
