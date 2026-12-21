import {
  assertUserErasable, contentTarget, contentConfirmation, previewContentErasure, confirmContentErasure,
  conversationTarget, protectedDeletion, previewConversation, eraseConversation, cleanUpConversation,
} from '../services/accountErasure/content';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { protectedProcedure, router } from '../trpc';
import { confirmAccountErasure, loadAccountErasurePreview } from '../services/accountErasure/service';
import { removeSessionPhotos } from '../services/chatPhotos/photos';

function requireServiceRole(hasSupabaseAdminPrivileges: boolean) {
  if (!hasSupabaseAdminPrivileges) {
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: '注销服务暂时不可用，请稍后重试' });
  }
}

export const accountRouter = router({
  contentErasurePreview: protectedProcedure.input(contentTarget).query(({ ctx, input }) => {
    assertUserErasable(input.kind);
    requireServiceRole(ctx.hasSupabaseAdminPrivileges);
    return previewContentErasure(ctx.supabaseAdmin, ctx.profileId, input);
  }),
  contentErasureConfirm: protectedProcedure.input(contentConfirmation).mutation(({ ctx, input }) => {
    assertUserErasable(input.kind);
    requireServiceRole(ctx.hasSupabaseAdminPrivileges);
    if (input.kind === 'session') throw new TRPCError({ code:'CONFLICT', message:'CONTENT_ERASURE_PREVIEW_CHANGED' });
    return confirmContentErasure(ctx.supabaseAdmin, ctx.profileId, input);
  }),
  conversationPreview: protectedProcedure.input(conversationTarget).query(({ctx,input})=>{
    requireServiceRole(ctx.hasSupabaseAdminPrivileges);
    return previewConversation(ctx.supabaseAdmin,ctx.profileId,input.sessionId);
  }),
  conversationErasure: protectedProcedure.input(protectedDeletion).mutation(async ({ ctx, input }) => {
    requireServiceRole(ctx.hasSupabaseAdminPrivileges);
    const erased = await eraseConversation(ctx.supabaseAdmin, ctx.profileId, input);
    // The conversation's photos go with it (Owner 2026-11-13). Best effort, never fails the deletion: the 5-minute cron deletes
    // whatever is left of a deleted conversation (cleanOrphanPhotos).
    await removeSessionPhotos(ctx.supabaseAdmin, ctx.profileId, erased.id);
    return erased;
  }),
  /** Background cleanup after conversationErasure; the cron sweep is the backstop. */
  conversationErasureCleanup: protectedProcedure.input(conversationTarget).mutation(({ ctx, input }) => {
    requireServiceRole(ctx.hasSupabaseAdminPrivileges);
    return cleanUpConversation(ctx.supabaseAdmin, ctx.profileId, input);
  }),
  erasurePreview: protectedProcedure.query(async ({ ctx }) => {
    requireServiceRole(ctx.hasSupabaseAdminPrivileges);
    return loadAccountErasurePreview(ctx.supabaseAdmin, ctx.profileId);
  }),

  erasureConfirm: protectedProcedure
    .input(z.object({ requestId: z.string().uuid(), acknowledged: z.literal(true) }).strict())
    .mutation(async ({ ctx, input }) => {
      requireServiceRole(ctx.hasSupabaseAdminPrivileges);
      return confirmAccountErasure({
        admin: ctx.supabaseAdmin,
        authClient: ctx.supabaseAuth,
        headers: ctx.headers,
        userId: ctx.profileId,
        requestId: input.requestId,
        nowMs: Date.now(),
      });
    }),
});
