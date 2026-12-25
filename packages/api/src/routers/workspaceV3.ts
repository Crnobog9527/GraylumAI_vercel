/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { protectedProcedure, router } from '../trpc';
import { readWorkspaceV3Access } from '../services/workspaceV3/access';

/** WORKSPACE-V3 (unfinished): whether the signed-in user may open the new workspace shell. Off without a service-role client. */
export const workspaceV3Router = router({
  access: protectedProcedure.query(({ ctx }) => ctx.hasSupabaseAdminPrivileges
    ? readWorkspaceV3Access(ctx.supabaseAdmin, ctx.profileId) : { enabled: false }),
});
