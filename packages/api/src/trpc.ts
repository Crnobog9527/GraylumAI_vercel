import { initTRPC, TRPCError } from '@trpc/server';
import { rateLimitErrorFormatter } from './lib/rateLimitError';
import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import { getAuthProvider, isEmailVerified } from './lib/auth';
import { ensureWorkspaceServerEnv } from './lib/serverEnv';
import { logger } from './lib/logger';
import { assertUsableUserStatus, normalizeUserStatus } from './lib/accountStatus';
import {createRuntimeBudget,withRuntimeBudget,type RuntimeBudget} from './services/turn/settings/budget';
import { openingGrantDigests, openingGrantIp } from './services/accountErasure/openingGrantIdentity';
import { noteOpeningGrant } from './services/signupGuard/giftAlert';
import { deriveProfileNickname, profileIdentityUpdate, profileInsertPhone } from './lib/profileIdentity';
import { readOwnPageProfile } from './lib/ownPageProfile';
import { procedureRateLimit } from './middleware/procedureRateLimit';
export {createRuntimeBudget,withRuntimeBudget};
type ApiSupabaseClient = SupabaseClient<any, 'public', any>;
type ApiContext = Awaited<ReturnType<typeof createTRPCContext>>;
type ProfileBootstrapFailureReason =
  | 'profile_create_failed'
  | 'opening_grant_failed'
  | 'service_role_unavailable';

const PROFILE_SELECT = 'id, role, credits, status, nickname, email, phone, membership_level, created_at';
const PROFILE_BOOTSTRAP_RECOVERY_CUTOFF_MS = Date.parse('2026-06-25T00:00:00.000Z');

export const createTRPCContext = async (opts: {
  headers: Headers;
  runtimeBudget?: RuntimeBudget;
  supabaseAdmin?: ApiSupabaseClient;
  pageReadOnly?: boolean;
  user?: User | null;
  supabaseAuth?: ApiSupabaseClient | null;
  /** Runs work after the response (Next after(), Vercel waitUntil); absent outside a route handler. */
  scheduleAfter?: (task: () => Promise<unknown>) => void;
  refreshPublicSite?: () => void;
  /** This deployment's origin, for internal relays (FUSION-BACKGROUND). */
  origin?: string;
}) => {
  const runtimeBudget=opts.runtimeBudget??createRuntimeBudget();
  const budgetFetch=withRuntimeBudget(runtimeBudget,fetch,true);
  ensureWorkspaceServerEnv();
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
  const hasSupabaseAdminPrivileges = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY);
  const supabasePublic = createClient(supabaseUrl, supabaseAnonKey, {global:{fetch:budgetFetch}});
  const supabaseAdmin = hasSupabaseAdminPrivileges
    ? opts.supabaseAdmin ?? createClient(supabaseUrl, process.env.SUPABASE_SERVICE_ROLE_KEY!, {global:{fetch:budgetFetch}})
    : null;

  let user = opts.user ?? null;
  let supabaseAuth = opts.supabaseAuth ?? null;

  if (!supabaseAuth && !user) {
    // Get token from Authorization header
    const authHeader = opts.headers.get('Authorization') ?? '';
    const token = authHeader.replace('Bearer ', '');

    if (token) {
      supabaseAuth = createClient(supabaseUrl, supabaseAnonKey, {
        global: {
          fetch:budgetFetch,
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      });

      const { data: { user: authUser }, error } = await supabaseAuth.auth.getUser(token);
      if (!error && authUser) {
        user = authUser;
      }
    }
  } else if (opts.user === undefined && supabaseAuth) {
    const { data: { user: authUser }, error } = await supabaseAuth.auth.getUser();
    if (!error && authUser) {
      user = authUser;
    }
  }

  return {
    ...opts,
    runtimeBudget,
    supabase: supabaseAuth ?? supabasePublic,
    supabasePublic,
    // Keep the admin writer absent when the service-role credential is absent.
    // Privileged procedures are guarded by hasSupabaseAdminPrivileges.
    supabaseAdmin: supabaseAdmin as ApiSupabaseClient,
    supabaseAuth,
    hasSupabaseAdminPrivileges,
    user,
    authProvider: getAuthProvider(user),
    isEmailVerified: isEmailVerified(user),
  };
};

const t = initTRPC.context<typeof createTRPCContext>().create({ errorFormatter: rateLimitErrorFormatter });

export const { router, mergeRouters } = t;
export const publicProcedure = t.procedure;

function getOpeningGrantIdempotencyKey(userId: string) {
  return `opening_grant:${userId}`;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message?: unknown }).message);
  }

  return String(error);
}

function normalizeUserRole(role: unknown): 'user' | 'admin' {
  return role === 'admin' ? 'admin' : 'user';
}

function createProfileBootstrapError(reason: ProfileBootstrapFailureReason) {
  const messageByReason: Record<ProfileBootstrapFailureReason, string> = {
    profile_create_failed: 'profile_bootstrap_failed: 创建用户资料失败，请联系客服',
    opening_grant_failed: 'profile_bootstrap_failed: 初始化用户积分失败，请联系客服',
    service_role_unavailable: 'profile_bootstrap_failed: 服务端资料初始化未配置',
  };

  return new TRPCError({
    code: 'INTERNAL_SERVER_ERROR',
    message: messageByReason[reason],
  });
}

function isRecoverableBootstrapProfile(profile: Record<string, unknown>, normalizedEmail: string | null) {
  const createdAtMs = typeof profile.created_at === 'string'
    ? Date.parse(profile.created_at)
    : NaN;

  return Number.isFinite(createdAtMs)
    && createdAtMs >= PROFILE_BOOTSTRAP_RECOVERY_CUTOFF_MS
    && profile.role === 'user'
    && profile.status === 'active'
    && profile.membership_level === 'free'
    && Number(profile.credits) === 0
    && (!normalizedEmail || profile.email === normalizedEmail);
}

async function applyOpeningGrant(ctx: ApiContext, userId: string) {
  if (!ctx.user || ctx.user.id !== userId) throw new Error('OPENING_GRANT_IDENTITY_INVALID');
  const { data, error } = await ctx.supabaseAdmin.rpc('opening_grant_claim', {
    p_profile_id: userId,
    p_digests: openingGrantDigests(ctx.user), p_ip: openingGrantIp(ctx.headers), // BOT-GUARD same-IP rule
  });
  if (error) throw error;

  if (!data || typeof data.granted !== 'boolean') {
    throw new Error('atomic opening grant ledger RPC returned no rows');
  }
  await noteOpeningGrant(data); // BOT-GUARD: the day's grants passed half / 90% of the cap -> the Owner's alert
}

async function findOpeningGrantLedgerEntry(ctx: ApiContext, userId: string) {
  return ctx.supabaseAdmin
    .from('credit_transactions')
    .select('id, amount, balance_after, idempotency_key')
    .eq('user_id', userId)
    .eq('idempotency_key', getOpeningGrantIdempotencyKey(userId))
    .maybeSingle();
}

async function cleanupSafeBootstrapProfile(ctx: ApiContext, userId: string) {
  return ctx.supabaseAdmin
    .from('profiles')
    .delete()
    .eq('id', userId)
    .eq('role', 'user')
    .eq('status', 'active')
    .eq('membership_level', 'free')
    .eq('credits', 0);
}

async function recoverOpeningGrantForExistingBootstrapProfile(ctx: ApiContext, userId: string) {
  const { data: existingOpeningGrant, error: openingGrantLookupError } =
    await findOpeningGrantLedgerEntry(ctx, userId);

  if (existingOpeningGrant) {
    logger.warn('auth', 'profile_opening_grant_already_recorded', {
      userId,
      idempotencyKey: getOpeningGrantIdempotencyKey(userId),
      recovery: true,
    });
    return;
  }

  if (openingGrantLookupError) {
    logger.error('auth', 'profile_opening_grant_lookup_failed', {
      userId,
      error: getErrorMessage(openingGrantLookupError),
      recovery: true,
    });
    throw createProfileBootstrapError('opening_grant_failed');
  }

  try {
    await applyOpeningGrant(ctx, userId);
  } catch (openingGrantError) {
    logger.error('auth', 'profile_opening_grant_recovery_failed', {
      userId,
      error: getErrorMessage(openingGrantError),
    });

    const { data: recoveredOpeningGrant, error: recoveryLookupError } =
      await findOpeningGrantLedgerEntry(ctx, userId);

    if (recoveredOpeningGrant) {
      logger.warn('auth', 'profile_opening_grant_already_recorded', {
        userId,
        idempotencyKey: getOpeningGrantIdempotencyKey(userId),
        recovery: true,
      });
      return;
    }

    if (recoveryLookupError) {
      logger.error('auth', 'profile_opening_grant_lookup_failed', {
        userId,
        error: getErrorMessage(recoveryLookupError),
        recovery: true,
      });
    }

    throw createProfileBootstrapError('opening_grant_failed');
  }
}

async function recoverOpeningGrantIfRecoverableBootstrapProfile(
  ctx: ApiContext,
  userId: string,
  profile: Record<string, unknown>,
  normalizedEmail: string | null,
) {
  if (ctx.hasSupabaseAdminPrivileges && isRecoverableBootstrapProfile(profile, normalizedEmail)) {
    await recoverOpeningGrantForExistingBootstrapProfile(ctx, userId);
  }
}

async function fetchProfileById(client: ApiSupabaseClient, userId: string) {
  return client
    .from('profiles')
    .select(PROFILE_SELECT)
    .eq('id', userId)
    .single();
}

async function ensureProfile(ctx: ApiContext, pageRead = false) {
  if (!ctx.user) {
    throw new TRPCError({
      code: 'UNAUTHORIZED',
      message: 'You must be logged in to access this resource',
    });
  }

  const userScopedSupabase = ctx.supabaseAuth ?? ctx.supabase;
  const userId = ctx.user.id;
  const derivedNickname = deriveProfileNickname(ctx.user);
  const normalizedEmail = ctx.user.email || null; // Phone accounts carry an empty string.

  const page = pageRead ? await readOwnPageProfile(userScopedSupabase, userId) : null;
  // A missing display column or narrower grant must not break admission that only needs PROFILE_SELECT.
  const useAdmissionColumns = !page || (page.error && ['42501', '42703', 'PGRST204'].includes(page.error.code));
  const lookup = useAdmissionColumns ? await fetchProfileById(userScopedSupabase, userId) : page;
  let { data: profile, error: profileError } = lookup;

  if (!profile && profileError?.code !== 'PGRST116' && ctx.hasSupabaseAdminPrivileges) {
    logger.warn('auth', 'profile_user_scoped_lookup_failed_using_service_role', {
      code: profileError?.code ?? null,
    });

    const adminLookup = await fetchProfileById(ctx.supabaseAdmin, userId);
    profile = adminLookup.data;
    profileError = adminLookup.error;
  }

  if (profile && !profileError) {
    // A closed account is rejected by the caller; never re-sync identity or grant credits to it.
    if (normalizeUserStatus(profile.status) === 'deleted') {
      return { profileId: profile.id, userRole: normalizeUserRole(profile.role), userStatus: 'deleted' as const,
        userScopedSupabase };
    }

    await recoverOpeningGrantIfRecoverableBootstrapProfile(ctx, userId, profile, normalizedEmail);

    const shouldBackfillNickname = !profile.nickname?.trim();

    const identityUpdate = profileIdentityUpdate(profile, ctx.user); // Users write only nickname (0144); email/phone sync via service_role.
    const nicknameSync = shouldBackfillNickname
      ? await userScopedSupabase.from('profiles').update({ nickname: derivedNickname }).eq('id', userId) : null;
    const emailSync = identityUpdate && ctx.hasSupabaseAdminPrivileges
      ? await ctx.supabaseAdmin.from('profiles').update(identityUpdate).eq('id', userId) : null;
    if (nicknameSync?.error || emailSync?.error) {
      logger.warn('auth', 'profile_sync_failed', { nickname: !!nicknameSync?.error, email: !!emailSync?.error });
    }

    return {
      // A fallback reader uses the original user-scoped lookup after bootstrap/identity writes or an admin lookup.
      pageProfile: page?.data && !page.error && !shouldBackfillNickname && !identityUpdate
        && !(ctx.hasSupabaseAdminPrivileges && isRecoverableBootstrapProfile(profile, normalizedEmail)) ? page.data : null,
      profileId: profile.id,
      userRole: normalizeUserRole(profile.role),
      userStatus: normalizeUserStatus(profile.status),
      userScopedSupabase,
    };
  }

  const isNotFound = profileError?.code === 'PGRST116';

  if (!isNotFound) {
    logger.error('auth', 'profile_query_failed', {
      code: profileError?.code ?? null,
    });
    throw new TRPCError({
      code: 'INTERNAL_SERVER_ERROR',
      message: '获取用户资料失败，请稍后重试',
    });
  }

  if (!ctx.hasSupabaseAdminPrivileges) {
    logger.error('auth', 'profile_bootstrap_service_role_unavailable');
    throw createProfileBootstrapError('service_role_unavailable');
  }

  const { data: newProfile, error: createError } = await ctx.supabaseAdmin
    .from('profiles')
    .insert({
      id: userId,
      email: normalizedEmail, ...profileInsertPhone(ctx.user),
      nickname: derivedNickname,
      role: 'user',
      status: 'active',
      membership_level: 'free',
      credits: 0,
    })
    .select(PROFILE_SELECT)
    .single();

  if (createError) {
    logger.error('auth', 'profile_create_failed', {
      code: createError.code,
      conflict: createError.code === '23505',
    });

    if (createError.code === '23505') {
      const { data: existingProfile } = await fetchProfileById(ctx.supabaseAdmin, userId);

      if (existingProfile) {
        await recoverOpeningGrantIfRecoverableBootstrapProfile(ctx, userId, existingProfile, normalizedEmail);

        return {
          profileId: existingProfile.id,
          userRole: normalizeUserRole(existingProfile.role),
          userStatus: normalizeUserStatus(existingProfile.status),
          userScopedSupabase,
        };
      }
    }

    throw createProfileBootstrapError('profile_create_failed');
  }

  if (!newProfile) {
    logger.error('auth', 'profile_create_returned_no_rows');
    throw createProfileBootstrapError('profile_create_failed');
  }

  try {
    await applyOpeningGrant(ctx, userId);
  } catch (openingGrantError) {
    logger.error('auth', 'profile_opening_grant_failed', {
      userId,
      error: getErrorMessage(openingGrantError),
    });

    const { data: existingOpeningGrant, error: openingGrantLookupError } =
      await findOpeningGrantLedgerEntry(ctx, userId);

    if (existingOpeningGrant) {
      logger.warn('auth', 'profile_opening_grant_already_recorded', {
        userId,
        idempotencyKey: getOpeningGrantIdempotencyKey(userId),
      });

      return {
        profileId: newProfile.id,
        userRole: normalizeUserRole(newProfile.role),
        userStatus: normalizeUserStatus(newProfile.status),
        userScopedSupabase,
      };
    }

    if (openingGrantLookupError) {
      logger.error('auth', 'profile_opening_grant_lookup_failed', {
        userId,
        error: getErrorMessage(openingGrantLookupError),
      });

      throw createProfileBootstrapError('opening_grant_failed');
    }

    const { error: cleanupError } = await cleanupSafeBootstrapProfile(ctx, userId);

    if (cleanupError) {
      logger.error('auth', 'profile_opening_grant_cleanup_failed', {
        userId,
        error: getErrorMessage(cleanupError),
      });
    }

    throw createProfileBootstrapError('opening_grant_failed');
  }

  return {
    profileId: newProfile.id,
    userRole: normalizeUserRole(newProfile.role),
    userStatus: normalizeUserStatus(newProfile.status),
    userScopedSupabase,
  };
}

// Batched queries reaching admission together share the profile bootstrap already in progress. Drop
// the result before releasing the waiters: a later check (including every mutation) reads live.
const checkingProfiles = new WeakMap<ApiContext, ReturnType<typeof ensureProfile>>();
function checkQueryProfile(ctx: ApiContext) {
  const pending = checkingProfiles.get(ctx);
  if (pending) return pending;
  const check = ensureProfile(ctx, ctx.pageReadOnly).finally(() => checkingProfiles.delete(ctx));
  checkingProfiles.set(ctx, check);
  return check;
}

export const protectedProcedure = t.procedure.use(procedureRateLimit).use(async ({ ctx, next, type }) => {
  if (!ctx.user) {
    throw new TRPCError({
      code: 'UNAUTHORIZED',
      message: 'You must be logged in to access this resource',
    });
  }

  if (!ctx.isEmailVerified) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'EMAIL_NOT_VERIFIED',
    });
  }

  const admission = await (type === 'query' ? checkQueryProfile(ctx) : ensureProfile(ctx));
  const { profileId, userRole, userStatus, userScopedSupabase } = admission;
  assertUsableUserStatus(userStatus);

  return next({
    ctx: {
      ...ctx,
      supabase: userScopedSupabase,
      userScopedSupabase,
      pageProfile: admission.pageProfile,
      user: ctx.user,
      profileId,
      userRole,
      userStatus,
    },
  });
});

/**
 * Admin procedure - requires user to have admin role
 * Extends protectedProcedure with additional role check
 */
export const adminProcedure = protectedProcedure.use(async ({ ctx, next }) => {
  if (ctx.userRole !== 'admin') {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'You do not have permission to access this resource. Admin role required.',
    });
  }

  if (!ctx.hasSupabaseAdminPrivileges) {
    throw new TRPCError({
      code: 'INTERNAL_SERVER_ERROR',
      message: 'Supabase service role credentials are not configured.',
    });
  }

  return next({
    ctx: {
      ...ctx,
      supabase: ctx.supabaseAdmin,
      userScopedSupabase: ctx.userScopedSupabase,
    },
  });
});
