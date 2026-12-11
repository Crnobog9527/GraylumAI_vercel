/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { TRPCError } from '@trpc/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { rowFor, type ConfigurationRows } from './turn/settings/settingsRows';
import { pageSettingsRows, queryCatalogRead, requestQueryRead } from './turn/settings/catalogCache';
import { refreshStripeTestClockUser } from './payments/stripeTestClock';
import { evaluateAction, getState, loadLatestMembershipFacts } from './membershipEligibility';
import {
  entitlementRowShape, FUSION_COMPARE_SETTING, fusionCompareLimitSchema, membershipLevelSchema,
  publishMonitorEntitlementShape, type MembershipLevel,
} from './membershipEntitlementConfig';

const profileSchema = z.object({
  membership_level: membershipLevelSchema,
  status: z.literal('active'),
  is_deleted: z.literal('false'),
});
const planSchema = z.object({ id: z.string(), level: membershipLevelSchema, ...entitlementRowShape });
const publishPlanSchema = z.object(publishMonitorEntitlementShape);
const PUBLISH_COLUMNS = 'allow_publish,own_data_window_days,allow_benchmark_monitor,allow_weekly_auto_review';
const PUBLISH_CLOSED = Object.freeze({ allow_publish: false, own_data_window_days: 0,
  allow_benchmark_monitor: false, allow_weekly_auto_review: false });

function unavailable(): never {
  throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'ENTITLEMENTS_UNAVAILABLE' });
}

async function readPlan(client: SupabaseClient, level: MembershipLevel) {
  // is_active is a catalog/checkout switch, not revocation of previously granted membership.
  // Site-wide, admin-written: through the catalog cache (a change to membership_plans bumps the settings version).
  const baseColumns = 'id,level,allow_fusion_review,allow_fusion_compare,library_storage_bytes,positioning_profile_limit';
  const result = await queryCatalogRead(client, 'settings', 'membership-plan-with-publish:' + level, async () => {
    const combined = await client.from('membership_plans').select(baseColumns + ',' + PUBLISH_COLUMNS).eq('level', level).limit(2);
    // A schema predating the optional publish columns still serves the original entitlements.
    if (combined.error?.code === '42703' || combined.error?.code === 'PGRST204') {
      return client.from('membership_plans').select(baseColumns).eq('level', level).limit(2);
    }
    return combined;
  });
  const parsed = z.array(planSchema).length(1).safeParse(result.data);
  if (result.error || !parsed.success) unavailable();
  const publish = publishPlanSchema.safeParse(result.data?.[0]);
  return { ...parsed.data[0]!, publish: publish.success ? publish.data : PUBLISH_CLOSED };
}

// Only display callers pass a profile from this request's successful, unchanged RLS admission.
type PickerProfile = { id?: unknown; membership_level?: unknown; status?: unknown; is_deleted?: unknown };
async function resolveCurrentMembership(client: SupabaseClient, profileId: string, pickerProfile?: PickerProfile | null) {
  // All callers provide the server-owned admin client. User-scoped eligibility remains strictly read-only.
  await refreshStripeTestClockUser(client, profileId);
  const [profileResult, facts] = await Promise.all([
    pickerProfile?.id === profileId && typeof pickerProfile.is_deleted === 'string' ? { data: pickerProfile, error: null }
      : client.from('profiles').select('membership_level,status,is_deleted').eq('id', profileId).single(),
    loadLatestMembershipFacts(client, profileId),
  ]);
  if (profileResult.error || facts.error) unavailable();
  const profile = profileSchema.safeParse(profileResult.data);
  if (!profile.success) {
    if (profileResult.data && (profileResult.data.status !== 'active' || profileResult.data.is_deleted !== 'false')) {
      throw new TRPCError({ code: 'FORBIDDEN', message: 'ENTITLEMENTS_ACCOUNT_UNAVAILABLE' });
    }
    unavailable();
  }
  const snapshot = getState({ profileLevel: profile.data.membership_level, ...facts });
  let state = snapshot.state;
  let level: MembershipLevel = ['active', 'cancel_at_period_end', 'admin_override'].includes(state)
    ? snapshot.level : 'free';
  let plan = await readPlan(client, level);
  if (['active', 'cancel_at_period_end'].includes(state) && facts.latestSubscription?.membership_plan_id !== plan.id) {
    level = 'free';
    state = 'inconsistent';
    plan = await readPlan(client, level);
  }
  return { profileLevel: profile.data.membership_level, state, level, plan, snapshot };
}

async function displayMembership(client: SupabaseClient, profileId: string, profile?: PickerProfile | null) {
  if (profile === undefined) return resolveCurrentMembership(client, profileId);
  return (await requestQueryRead(client, 'picker-membership:' + profileId, async () => ({
    data: await resolveCurrentMembership(client, profileId, profile), error: null,
  }))).data;
}

// Used by OPC before its transaction. The RPC locks the profile and applies the
// lower of this fresh effective tier and the locked profile tier.
export async function readPositioningProfileEntitlement(client: SupabaseClient, profileId: string) {
  try {
    const current = await resolveCurrentMembership(client, profileId);
    return Object.freeze({
      level: current.level,
      profileLevel: current.profileLevel,
      positioningProfileLimit: current.plan.positioning_profile_limit,
    });
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    unavailable();
  }
}

/** The own post data window and benchmark right, for the free chat's tools (before turn_open): the member's state is read live, the plan
 *  columns come from the catalog cache, and nothing else of the full entitlements (no Fusion setting) is read. */
export async function readOwnDataTier(client: SupabaseClient, profileId: string, profile?: PickerProfile | null) {
  try {
    const current = await displayMembership(client, profileId, profile);
    const publish = current.plan.publish;
    return Object.freeze({ level: current.level, ownDataWindowDays: publish.own_data_window_days,
      allowBenchmarkMonitor: publish.allow_benchmark_monitor });
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    unavailable();
  }
}

// A fresh read for a NEW action. This projection is not a Runtime admission token: consumers
// must recheck inside their creation/reservation transaction and freeze the resulting allowance.
// client is server-owned; the public route binds profileId exclusively to authenticated context.
export async function readMembershipEntitlements(client: SupabaseClient, profileId: string,
  settings?: Promise<ConfigurationRows>, profile?: PickerProfile | null) {
  try {
    settings ??= pageSettingsRows(client, [FUSION_COMPARE_SETTING]);
    const [current, settingResult] = await Promise.all([
      displayMembership(client, profileId, profile),
      settings ? settings.then(rows => rowFor(rows, FUSION_COMPARE_SETTING))
        : client.from('system_settings').select('value').eq('key', FUSION_COMPARE_SETTING).single(),
    ]);
    if (settingResult.error) unavailable();
    const limit = fusionCompareLimitSchema.safeParse(settingResult.data?.value);
    if (!limit.success) unavailable();
    const publish = current.plan.publish;
    // Reuse the existing reasons/messages, never the checkout allowed flag as a feature permission.
    const needsAttention = ['payment_attention', 'refunded_requires_policy', 'inconsistent'].includes(current.state);
    const decision = evaluateAction({ ...current.snapshot, state: current.state, action: 'create_membership_checkout',
      targetLevel: null, targetBillingCycle: null });
    return Object.freeze({
      level: current.level,
      state: current.state,
      reasonCode: needsAttention ? decision.reasonCode : 'ENTITLEMENTS_RESOLVED',
      safeMessage: needsAttention ? decision.safeMessage : '',
      allowFusionReview: current.plan.allow_fusion_review,
      allowFusionCompare: current.plan.allow_fusion_compare,
      libraryStorageBytes: current.plan.library_storage_bytes,
      positioningProfileLimit: current.plan.positioning_profile_limit,
      fusionCompareMaxModels: limit.data,
      allowPublish: publish.allow_publish,
      ownDataWindowDays: publish.own_data_window_days,
      allowBenchmarkMonitor: publish.allow_benchmark_monitor,
      allowWeeklyAutoReview: publish.allow_weekly_auto_review,
    });
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    unavailable();
  }
}

export type MembershipEntitlements = Awaited<ReturnType<typeof readMembershipEntitlements>>;

// Only trusted, freshly read server values. Do not accept this object from client input;
// the transaction-level consumer must also enforce model availability/allowlists and quotas.
export function assertFusionEntitlement(
  entitlements: MembershipEntitlements,
  mode: 'review' | 'compare',
  modelCount: number,
) {
  if (mode !== 'review' && mode !== 'compare') {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'ENTITLEMENTS_INVALID_MODE' });
  }
  if (!(mode === 'review' ? entitlements.allowFusionReview : entitlements.allowFusionCompare)) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'ENTITLEMENTS_FUSION_FORBIDDEN' });
  }
  if (mode === 'compare' && (!Number.isInteger(modelCount) || modelCount < 2
    || modelCount > entitlements.fusionCompareMaxModels || modelCount > 8)) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'ENTITLEMENTS_COMPARE_MODEL_LIMIT' });
  }
}
