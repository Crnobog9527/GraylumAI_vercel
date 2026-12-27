/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { BILLING_UNIT_SETTING_KEYS } from '../../billingUnit';
import { FUSION_SETTINGS_KEY } from '../../fusion/settings';
import { FUSION_COMPARE_SETTING } from '../../membershipEntitlementConfig';
import { PUBLISH_MONITOR_SWITCH } from '../../publishMonitor/foundation';
import { PUBLISH_LISTED_SWITCH } from '../../publishMonitor/publicFeatures';
import { REVIEW_SWITCH } from '../../publishMonitor/reviewSettings';
import { RECOGNITION_SWITCH } from '../../library/recognitionSwitch';
import { PAYG_PRODUCTION_SETTING } from '../admission/paygHostPolicy';
import { rowFor } from './settingsRows';
import { preparePageSettings } from './catalogCache';
import { MODEL_CHOICE_SETTING_KEYS } from './defaultModel';
import { realRuntimeEnvironment } from './productionEnvironment';

/** Restrict the service-role query to display settings consumed by the procedures in this GET.
 * Each consumer still parses only its own keys. No row survives the HTTP request. */
export function pageSettingsForRequest(admin: Pick<SupabaseClient, 'from'> | null, paths: readonly string[]) {
  if (!admin) return undefined;
  const keys = new Set(['maintenance_mode']);
  for (const path of paths) {
    switch (path) {
      case 'publishMonitor.features':
        keys.add(REVIEW_SWITCH).add(PUBLISH_LISTED_SWITCH).add(PUBLISH_MONITOR_SWITCH);
        break;
      case 'publishMonitor.connections':
        keys.add(PUBLISH_MONITOR_SWITCH);
        break;
      case 'publishMonitor.data':
        keys.add(PUBLISH_MONITOR_SWITCH).add(FUSION_COMPARE_SETTING);
        break;
      case 'library.recognitionEnabled':
        keys.add(RECOGNITION_SWITCH);
        break;
      case 'fusionReview.available':
        keys.add(FUSION_SETTINGS_KEY);
        break;
      case 'fusionCompare.options':
      case 'runtime.choices':
        for (const key of MODEL_CHOICE_SETTING_KEYS) keys.add(key);
        break;
    }
  }
  if (realRuntimeEnvironment(process.env) === 'production' &&
      paths.some(path => ['opc.catalog', 'fusionCompare.options', 'runtime.choices'].includes(path))) {
    keys.add(PAYG_PRODUCTION_SETTING);
    for (const key of Object.values(BILLING_UNIT_SETTING_KEYS)) keys.add(key);
  }
  return preparePageSettings(admin, keys, async () => {
    const { data, error } = await admin.from('system_settings').select('key,value').in('key', [...keys]);
    return { data, error };
  });
}

/** One settings row on its own, for a switch that no page's shared read above carries. */
export const readSettingRow = (admin: Pick<SupabaseClient, 'from'>, key: string) =>
  admin.from('system_settings').select('value').eq('key', key).maybeSingle();

export async function readPageMaintenanceSetting(admin: SupabaseClient, paths: readonly string[]):
  Promise<ReturnType<typeof rowFor> | Awaited<ReturnType<typeof readSettingRow>>> {
  const settings = pageSettingsForRequest(admin, paths);
  return settings
    ? rowFor(await settings, 'maintenance_mode')
    : await readSettingRow(admin, 'maintenance_mode');
}
