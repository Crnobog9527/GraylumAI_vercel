/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { logger } from '../../lib/logger';
import { paygProductionSettings } from '../turn/admission/paygHostPolicy';
import { RUNTIME_PAYG_SETTING } from '../turn/settingKeys';
import { buildProfile, type PassedSample } from './evaluate';
import type { AdmissionRoute } from './route';
import type { ActiveRun } from './state';

/*
 * MODEL-ADMIT: writes the measured profile into runtime_payg, the setting every turn quote reads. Every other profile and field
 * is kept as it is; this model's previous profile (any route) is replaced, so a model keeps exactly one. The write is a
 * compare-and-swap of the whole value, and the result must still parse as the settings schema, so a run can never leave a
 * setting that turns refuse. The switch (enabled) is not touched.
 */
export async function writeAdmittedProfile(admin: SupabaseClient, run: ActiveRun, route: AdmissionRoute)
  : Promise<{ ok: true; purposes: string[] } | { ok: false; reason: 'profile_invalid' | 'payg_missing' | 'profiles_full' | 'write_failed' }> {
  const samples: PassedSample[] = route.plan.samples.map(sample => {
    const result = run.results[sample.id];
    return { ...sample, rB: result?.state === 'passed' ? result.rB : NaN, rT: result?.state === 'passed' ? result.rT : NaN };
  });
  if (samples.some(sample => !Number.isFinite(sample.rB) || !Number.isFinite(sample.rT))) return { ok: false, reason: 'profile_invalid' };
  const profile = buildProfile({ runId: run.id, manifestHash: run.manifestHash, model: run.model, endpointTag: run.endpointTag,
    outputLimit: run.outputLimit, reasoning: run.reasoning, samples });
  if (!profile) return { ok: false, reason: 'profile_invalid' };
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const row = await admin.from('system_settings').select('value').eq('key', RUNTIME_PAYG_SETTING).maybeSingle();
    if (row.error) return { ok: false, reason: 'write_failed' };
    const current = paygProductionSettings.safeParse(row.data?.value);
    if (!current.success) return { ok: false, reason: 'payg_missing' };
    const profiles = [...current.data.profiles.filter(p => p.model !== run.model), profile];
    if (profiles.length > 16) return { ok: false, reason: 'profiles_full' };
    const next = paygProductionSettings.safeParse({ ...(row.data!.value as object), profiles });
    if (!next.success) return { ok: false, reason: 'profile_invalid' };
    const saved = await admin.from('system_settings').update({ value: { ...(row.data!.value as object), profiles } })
      .eq('key', RUNTIME_PAYG_SETTING).eq('value', JSON.stringify(row.data!.value)).select('key');
    if (saved.error) return { ok: false, reason: 'write_failed' };
    if (saved.data?.length) {
      logger.info('api', 'model_admission_profile_written', { runId: run.id, model: run.model, route: run.endpointTag,
        profileVersion: profile.profileVersion });
      return { ok: true, purposes: [...profile.purposes] };
    }
  }
  return { ok: false, reason: 'write_failed' };
}
