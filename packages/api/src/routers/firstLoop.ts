/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { protectedProcedure, router } from '../trpc';
import { readMembershipEntitlements } from '../services/membershipEntitlements';
import { readWorkspaceV3Access } from '../services/workspaceV3/access';

// Read-only sample. No production target, provider call, publish job or real work mutation.
export function allowsFirstLoopHost(env: Record<string, string | undefined>) {
  const database = env.V3_RUNTIME_STAGING_DATABASE_HOST;
  return env.VERCEL === '1' && env.VERCEL_PROJECT_PRODUCTION_URL === 'auth-staging.graylum.com'
    && env.VERCEL_GIT_REPO_OWNER === 'Crnobog9527' && env.VERCEL_GIT_REPO_SLUG === 'GraylumAI_vercel'
    && !!env.V3_RUNTIME_STAGING_PROJECT_ID && env.VERCEL_PROJECT_ID === env.V3_RUNTIME_STAGING_PROJECT_ID
    && !env.V3_RUNTIME_PRODUCTION_PROJECT_ID && !env.V3_RUNTIME_PRODUCTION_DATABASE_HOST
    && !!database && /^[a-z0-9]+\.supabase\.co$/.test(database)
    && [`https://${database}`, `https://${database}/`].includes(env.NEXT_PUBLIC_SUPABASE_URL ?? '')
    && (env.VERCEL_GIT_COMMIT_REF === 'staging'
      || (env.VERCEL_ENV === 'preview' && env.VERCEL_GIT_COMMIT_REF === 'codex/w6-d7-flow'));
}

export const firstLoopRouter = router({
  access: protectedProcedure.query(async ({ ctx }) => {
    if (!ctx.hasSupabaseAdminPrivileges || !allowsFirstLoopHost(process.env)) return null;
    const access = await readWorkspaceV3Access(ctx.supabaseAdmin, ctx.profileId);
    if (!access.enabled) return null;
    const { level } = await readMembershipEntitlements(ctx.supabaseAdmin, ctx.profileId);
    return level === 'pro' || level === 'gold' ? { actor: ctx.profileId } : null;
  }),
});
