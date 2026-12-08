/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { decimal } from '../turn/provider/decimal';
import { openRouterCallBound } from '../turn/provider/openRouterPolicy';
import { PAYG_PROFILE_MAX_BYTES } from '../turn/admission/paygHostPolicy';
import { stopLossSettings } from '../turn/policy';
import { CORE_PATH_SETTING } from '../turn/settingKeys';
import type { AdmissionRoute } from './route';
import { readSetting } from './state';

/*
 * MODEL-ADMIT (controller 2026-12-08): a model is admitted only if one of its calls cannot freeze more than the stop-loss single
 * call limit (core_path_v2.stopLoss.uFastUsd). The bound is the largest call the written profile allows: its byte cap plus
 * template and margin as prompt tokens, and the route's output limit, at the route's prices (the turn quote's bound for a
 * request at the profile's byte cap). Checked before any money is spent and again before the profile is written.
 */
const TEMPLATE_AND_MARGIN = 8192;

export function callUpperUsd(route: Pick<AdmissionRoute, 'limits' | 'outputLimit'>) {
  return openRouterCallBound(route.limits, route.outputLimit, PAYG_PROFILE_MAX_BYTES + TEMPLATE_AND_MARGIN).upperUsd;
}

export async function freezeCheck(admin: SupabaseClient, route: Pick<AdmissionRoute, 'limits' | 'outputLimit'>)
  : Promise<{ ok: boolean; reason?: 'freeze_over_limit' | 'stop_loss_unavailable'; callUpperUsd: string; uFastUsd: string | null }> {
  const upper = callUpperUsd(route);
  const row = await readSetting(admin, CORE_PATH_SETTING);
  const parsed = stopLossSettings.safeParse((row?.value as { stopLoss?: unknown } | null)?.stopLoss);
  if (!parsed.success || parsed.data.uFastUsd >= 1e12) return { ok: false, reason: 'stop_loss_unavailable', callUpperUsd: upper, uFastUsd: null };
  const uFastUsd = parsed.data.uFastUsd.toFixed(12);
  return decimal(upper) <= decimal(uFastUsd) ? { ok: true, callUpperUsd: upper, uFastUsd }
    : { ok: false, reason: 'freeze_over_limit', callUpperUsd: upper, uFastUsd };
}
