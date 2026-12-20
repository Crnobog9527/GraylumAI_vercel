/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { TRPCError } from '@trpc/server';
import { protectedProcedure, router } from '../trpc';
import { assertStagingReadAccess } from '../services/turn/settings/stagingPolicy';
import { stagingRuntimeWindow } from '../services/turn/settings/stagingEnvironment';
import { readMembershipEntitlements } from '../services/membershipEntitlements';
import { opcService } from '../services/opc/service';
import { finalTopics, resolveTopic, selection } from '../services/avatarVideo/topics';
import { simulate } from '../services/avatarVideo/simulation';

// This entry is only for approved staging test accounts. There is deliberately no switch to a paid transport.
const preview = protectedProcedure.use(async ({ ctx, next }) => {
  try {
    stagingRuntimeWindow(process.env, true);
    if (!ctx.hasSupabaseAdminPrivileges) throw new Error('DENIED');
    await assertStagingReadAccess(ctx.supabaseAdmin, ctx.user.id, process.env);
  } catch { throw new TRPCError({ code: 'FORBIDDEN' }); }
  const { level } = await readMembershipEntitlements(ctx.supabaseAdmin, ctx.profileId);
  const member = level === 'pro' || level === 'gold';
  const read = () => opcService(ctx.userScopedSupabase, ctx.supabaseAdmin, undefined, ctx.user.id).library({});
  return next({ ctx: { member, read } });
});

export const avatarVideoRouter = router({
  topics: preview.query(async ({ ctx }) => ({
    member: ctx.member, topics: ctx.member ? finalTopics(await ctx.read()) : [],
  })),
  simulate: preview.input(selection).mutation(async ({ ctx, input }) => {
    if (!ctx.member) throw new TRPCError({ code: 'FORBIDDEN' });
    const topic = resolveTopic(await ctx.read(), input);
    if (!topic) throw new TRPCError({ code: 'CONFLICT', message: 'AVATAR_SCRIPT_CHANGED' });
    return simulate({ ...input, script: topic.script });
  }),
});
