/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { protectedProcedure, router } from '../trpc';
import { readMembershipEntitlements } from '../services/membershipEntitlements';
import { readWorkspaceV3Access } from '../services/workspaceV3/access';

// Read-only sample. No production target, provider call, publish job or real work mutation.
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
  return env.VERCEL === '1' && env.VERCEL_PROJECT_PRODUCTION_URL === 'auth-staging.graylum.com'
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

export const firstLoopRouter = router({
  access: protectedProcedure.query(async ({ ctx }) => {
    const host = firstLoopHost();
    if (!ctx.hasSupabaseAdminPrivileges || !host) return null;
    const access = await readWorkspaceV3Access(ctx.supabaseAdmin, ctx.profileId);
    if (!access.enabled) return null;
    const { level } = await readMembershipEntitlements(ctx.supabaseAdmin, ctx.profileId);
    if (level !== 'pro' && level !== 'gold') return null;
    return { actor: ctx.profileId, ...(host === 'local' && { localSimulation: true }) };
  }),
});
