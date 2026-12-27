/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { TRPCError } from '@trpc/server';
import { workspaceReview, historyInput, reportInput, startInput, composeInput } from '../services/fusion/workspaceReview';
import { protectedProcedure, router } from '../trpc';
import { simulationAllowed, simulationRegistration } from '../services/firstLoopAccess';
export { allowsFirstLoopHost, firstLoopHost } from '../services/firstLoopAccess';

// Workspace practice stays separate from the paid jury turn and the formal adoption path.
const simulation = protectedProcedure.use(async ({ ctx, next }) => {
  if (!ctx.hasSupabaseAdminPrivileges || !ctx.supabaseAdmin || ctx.profileId !== ctx.user.id)
    throw new TRPCError({ code: 'FORBIDDEN' });
  const reports = workspaceReview(ctx.supabaseAdmin, ctx.userScopedSupabase, ctx.user.id);
  return next({ ctx: { reports } });
});

export const firstLoopRouter = router({
  fusionReview: router({
    history: simulation.input(historyInput).query(({ ctx, input }) => ctx.reports.history(input)),
    report: simulation.input(reportInput).query(({ ctx, input }) => ctx.reports.read(input)),
    simulate: simulation.input(startInput).mutation(({ ctx, input }) => ctx.reports.start(input)),
    preview: simulation.input(composeInput).mutation(({ ctx, input }) => ctx.reports.compose(input)),
  }),
  access: protectedProcedure.query(async ({ ctx }) => {
    if (!ctx.hasSupabaseAdminPrivileges || !await simulationAllowed(ctx.supabaseAdmin, ctx.profileId)) return null;
    return { actor: ctx.profileId, localSimulation: true, simulationRegistration };
  }),
});
