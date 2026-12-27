/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { protectedProcedure, router } from '../trpc';
import { simulationAllowed, simulationRegistration } from '../services/firstLoopAccess';
export { allowsFirstLoopHost, firstLoopHost } from '../services/firstLoopAccess';

export const firstLoopRouter = router({
  access: protectedProcedure.query(async ({ ctx }) => {
    if (!ctx.hasSupabaseAdminPrivileges || !await simulationAllowed(ctx.supabaseAdmin, ctx.profileId)) return null;
    return { actor: ctx.profileId, localSimulation: true, simulationRegistration };
  }),
});
