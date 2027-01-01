/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { TRPCError } from '@trpc/server';
import { protectedProcedure, router } from '../trpc';
import { goalCoachEnabled } from '../services/firstLoopAccess';
import { readWorkspaceV3Access } from '../services/workspaceV3/access';
import { readWorkspaceV3Summary } from '../services/workspaceV3/summary';

/** WORKSPACE-V3 (unfinished): whether the signed-in user may open the new workspace shell, and what it shows. Off without a service-role client. */
export const workspaceV3Router = router({
  access: protectedProcedure.query(({ ctx }) => ctx.hasSupabaseAdminPrivileges
    ? readWorkspaceV3Access(ctx.supabaseAdmin, ctx.profileId) : { enabled: false }),
  /** The user's own brands. Refused for everyone who is not on the list, whatever the page asks for. */
  summary: protectedProcedure.query(async ({ ctx }) => {
    const access = ctx.hasSupabaseAdminPrivileges ? await readWorkspaceV3Access(ctx.supabaseAdmin, ctx.profileId) : { enabled: false };
    if (!access.enabled) throw new TRPCError({ code: 'FORBIDDEN', message: 'WORKSPACE_V3_OFF' });
    try {
      const summary = await readWorkspaceV3Summary(ctx.supabaseAdmin, ctx.profileId);
      return goalCoachEnabled() ? { ...summary, goalCoachActor: ctx.profileId } : summary;
    } catch (cause) {
      throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'WORKSPACE_V3_UNAVAILABLE', cause });
    }
  }),
});
