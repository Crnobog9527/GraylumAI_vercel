/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { readMembershipEntitlements } from './membershipEntitlements';
import { readSettingRow } from './turn/settings/pageSettings';
import { readWorkspaceV3Access, workspaceV3Allows } from './workspaceV3/access';

export const simulationRegistration = 'sim-blank-seven';
export const simulationModule = '41500000-0000-4000-8000-000000004403';

export function allowsFirstLoopHost(env: Record<string, string | undefined>) {
  // The isolated acceptance runner has three different loopback origins. It still needs the
  // workspace allowlist and a subscribed test user, exactly as on staging.
  if (!env.VERCEL && env.NODE_ENV === 'development' && env.SIM_KEEP_COMPILED === '1'
    && !env.V3_RUNTIME_PRODUCTION_PROJECT_ID && !env.V3_RUNTIME_PRODUCTION_DATABASE_HOST
    && !env.V3_RUNTIME_STAGING_PROJECT_ID && !env.V3_RUNTIME_STAGING_DATABASE_HOST) {
    return [env.SIM_ORIGIN, env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_APP_URL]
      .every(origin => /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin ?? ''));
  }
  const database = env.V3_RUNTIME_STAGING_DATABASE_HOST;
  return env.VERCEL_ENV !== 'preview' && env.VERCEL === '1' && env.VERCEL_PROJECT_PRODUCTION_URL === 'auth-staging.graylum.com'
    && env.VERCEL_GIT_REPO_OWNER === 'Crnobog9527' && env.VERCEL_GIT_REPO_SLUG === 'GraylumAI_vercel'
    && !!env.V3_RUNTIME_STAGING_PROJECT_ID && env.VERCEL_PROJECT_ID === env.V3_RUNTIME_STAGING_PROJECT_ID
    && !env.V3_RUNTIME_PRODUCTION_PROJECT_ID && !env.V3_RUNTIME_PRODUCTION_DATABASE_HOST
    && !!database && /^[a-z0-9]+\.supabase\.co$/.test(database)
    && [`https://${database}`, `https://${database}/`].includes(env.NEXT_PUBLIC_SUPABASE_URL ?? '')
    && env.VERCEL_GIT_COMMIT_REF === 'staging';
}

export function firstLoopHost(env: Record<string, string | undefined> = process.env) {
  if (!allowsFirstLoopHost(env)) return null;
  return env.VERCEL ? 'staging' : 'local';
}

export async function simulationAllowed(admin: SupabaseClient, actor: string) {
  if (!firstLoopHost() || !(await readWorkspaceV3Access(admin, actor)).enabled) return false;
  const { level } = await readMembershipEntitlements(admin, actor);
  return level === 'pro' || level === 'gold';
}

export function goalCoachEnabled(env: Record<string, string | undefined> = process.env) {
  return env.WORKSPACE_GOAL_COACH === '1' && firstLoopHost(env) === 'local';
}

export function positionsOn(env: Record<string, string | undefined> = process.env) {
  return env.WORKSPACE_PLATFORM_POSITION === '1' && simulationAccountHost(env);
}

export function reviewOn(env: Record<string, string | undefined> = process.env) {
  return firstLoopHost(env) === 'local' || positionsOn(env);
}

export function workVersionsOn(env: Record<string, string | undefined> = process.env) {
  return env.WORKSPACE_WORK_VERSIONS === '1' && positionsOn(env);
}

export function scheduleDraftsOn(env: Record<string, string | undefined> = process.env) {
  return env.WORKSPACE_SCHEDULE_DRAFTS === '1' && positionsOn(env);
}

export function scheduleSimulationOn(env: Record<string, string | undefined> = process.env) {
  return scheduleDraftsOn(env) && env.WORKSPACE_SCHEDULE_SIMULATION === '1';
}

export function planChangesOn(env: Record<string, string | undefined> = process.env) {
  return env.WORKSPACE_PLAN_CHANGES === '1' && positionsOn(env);
}

export function dayTasksOn(env: Record<string, string | undefined> = process.env) {
  return env.WORKSPACE_DAY_TASKS === '1' && positionsOn(env);
}

// First-month account repair must also work before platform enrollment is switched on.
export function simulationAccountHost(env: Record<string, string | undefined> = process.env) {
  const host = firstLoopHost(env);
  return host === 'local' || (host === 'staging'
    && env.VERCEL_ENV === 'production' && env.NEXT_PUBLIC_APP_URL === 'https://auth-staging.graylum.com'
    && env.V3_RUNTIME_STAGING_DATABASE_HOST === 'gvcpmcunmfrbxuwimxfa.supabase.co');
}

// Enrollment additionally requires the separate intake list.
export const platformAccess = positionsOn;

export async function intakeAllowed(admin: SupabaseClient, actor: string, requireRead = false) {
  try {
    const { data, error } = await readSettingRow(admin, 'workspace_platform_intake');
    if (error) throw error;
    return workspaceV3Allows(data?.value, actor);
  } catch {
    // Publication must not silently use the legacy path after a transient lookup error.
    if (requireRead) throw new Error('ARTIFACT_DENIED');
    return false;
  }
}
