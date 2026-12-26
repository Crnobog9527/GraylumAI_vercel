/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { TRPCError } from '@trpc/server';
import { Redis } from '@upstash/redis';
import { protectedProcedure, router } from '../trpc';
import { redisEnvironment } from '../services/redisEnvironment';
import { readWorkspaceV3Access } from '../services/workspaceV3/access';
import { advanceTrial, initialTrial, trialInput, trialView, type Trial } from '../services/positioningTrial/flow';
import { stagingRuntimeWindow } from '../services/turn/settings/stagingEnvironment';
import { runtimeRouter } from './runtime';

export function trialHost(env: Record<string, string | undefined>) {
  if (env.V3_RUNTIME_PRODUCTION_PROJECT_ID || env.V3_RUNTIME_PRODUCTION_DATABASE_HOST) return false;
  if (!env.VERCEL && env.NODE_ENV === 'development' && env.SIM_KEEP_COMPILED === '1' &&
      !env.V3_RUNTIME_STAGING_PROJECT_ID && !env.V3_RUNTIME_STAGING_DATABASE_HOST) {
    return [env.SIM_ORIGIN, env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_APP_URL, env.UPSTASH_REDIS_REST_URL]
      .every(url => /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(url ?? ''));
  }
  try { stagingRuntimeWindow(env, true); return true; }
  catch { return false; }
}

// One simulated Instagram account per tester. Never a source of membership, credits, real goals or published work.
const trial = protectedProcedure.use(async ({ ctx, next }) => {
  if (!trialHost(process.env) || !ctx.hasSupabaseAdminPrivileges || !(await readWorkspaceV3Access(ctx.supabaseAdmin, ctx.profileId)).enabled)
    throw new TRPCError({ code: 'NOT_FOUND', message: 'GROWTH_OFF' });
  const { error } = await ctx.supabaseAdmin.rpc('report_membership_check', { p_actor_id: ctx.profileId });
  if (error && error.message !== 'REPORT_MEMBERSHIP_REQUIRED')
    throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'REPORT_ENTITLEMENTS_UNAVAILABLE' });
  const redis = new Redis({ ...redisEnvironment(process.env), retry: { retries: 0 }, signal: () => AbortSignal.timeout(3000) });
  const key = 'workspace:positioning:trial:v1:' + ctx.profileId;
  const now = new Date().toISOString();
  const snapshot = await redis.get<Trial>(key) ?? initialTrial(now);
  return next({ ctx: { ...ctx, snapshot, redis, key, paid: !error, now } });
});

// An expired draft cannot silently replace a newer one, even when two tabs open the first question simultaneously.
const save = `
local old = redis.call('GET', KEYS[1])
if (old and cjson.decode(old).revision ~= tonumber(ARGV[1])) or (not old and ARGV[1] ~= '0') then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'EX', 86400)
return 1`;

export const positioningTrialRouter = router({
  read: trial.query(({ ctx }) => trialView(ctx.snapshot, ctx.paid, ctx.now)),
  advance: trial.input(trialInput).mutation(async ({ ctx, input }) => {
    const { snapshot, paid, now } = ctx;
    const quote = input.action.kind === 'generate' && snapshot.revision === input.revision
      ? await runtimeRouter.createCaller(ctx).reportAvailable() : { priceCredits: null };
    try {
      const next = advanceTrial(snapshot, input, paid, quote, now);
      if (next !== snapshot && await ctx.redis.eval(save, [ctx.key], [input.revision, JSON.stringify(next)]) !== 1)
        throw new Error('TRIAL_CONFLICT');
      return trialView(next, paid, now);
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (['TRIAL_CONFLICT', 'REPORT_PRICE_CHANGED', 'REPORT_DAILY_LIMIT'].includes(message))
        throw new TRPCError({ code: 'CONFLICT', message });
      throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'GROWTH_UNAVAILABLE' });
    }
  }),
});
