/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { protectedProcedure, router } from '../trpc';
import { grantList, grantLookup, mediaEdit, scopeEdit } from '../shared/libraryGrants';
import { grants, grantsOn } from '../services/library/grants';
import { simulationAllowed } from '../services/firstLoopAccess';
import { imageConfig, uploadImage } from '../services/library/productionImage';
import { imageRequest } from '../shared/productionImage';
import { beginInput } from '../services/library/content';
import { pdfBeginInput, pdfCompleteInput } from '../services/library/pdfContent';
import { wordBeginInput, wordCompleteInput } from '../services/library/wordContent';
import { libraryService } from '../services/library/service';
import { recognitionFailInput, recognitionSaveInput } from '../services/library/recognition';

// The existing tRPC HTTP entry enforces maintenance mode; actor is bound only from the session.
const procedure = protectedProcedure.use(async ({ ctx, next }) => {
  if (!ctx.hasSupabaseAdminPrivileges) throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'LIBRARY_UNAVAILABLE' });
  return next({ ctx: { ...ctx, library: libraryService(ctx.supabaseAdmin, ctx.profileId) } });
});
const document = z.object({ documentId: z.string().uuid() }).strict();
const scoped = procedure.use(({ctx, next}) => next({ctx:{...ctx, grants:grants(ctx.supabaseAdmin,ctx.profileId)}}));
export const libraryRouter = router({
  imageUploadOn: procedure.query(({ctx}) => !!imageConfig() && simulationAllowed(ctx.supabaseAdmin, ctx.profileId)),
  imageUpload: procedure.input(z.strictObject({
    file:imageRequest, action:z.enum(['begin','complete','abort']),
  })).mutation(({ctx,input}) => uploadImage(ctx.supabaseAdmin,ctx.profileId,input.file,input.action)),
  grantsOn: procedure.query(({ctx}) => grantsOn(ctx.supabaseAdmin,ctx.profileId)),
  grantPage: scoped.input(grantList).query(({ctx,input}) => ctx.grants.list(input)),
  grantReceipt: scoped.input(grantLookup).query(({ctx,input}) => ctx.grants.lookup(input.requestId)),
  grantEdit: scoped.input(scopeEdit).mutation(({ctx,input}) => ctx.grants.edit(input)),
  mediaEdit: scoped.input(mediaEdit).mutation(({ctx,input}) => ctx.grants.save(input)),
  beginPdfUpload: procedure.input(pdfBeginInput).mutation(({ ctx, input }) => ctx.library.beginPdf(input)),
  beginPdfTextUpload: procedure.input(document).mutation(({ ctx, input }) => ctx.library.beginPdfText(input.documentId)),
  completePdfUpload: procedure.input(pdfCompleteInput).mutation(({ ctx, input }) => ctx.library.completePdf(input)),
  beginWordUpload: procedure.input(wordBeginInput).mutation(({ ctx, input }) => ctx.library.beginWord(input)),
  beginWordTextUpload: procedure.input(document).mutation(({ ctx, input }) => ctx.library.beginWordText(input.documentId)),
  completeWordUpload: procedure.input(wordCompleteInput).mutation(({ ctx, input }) => ctx.library.completeWord(input)),
  beginUpload: procedure.input(beginInput).mutation(({ ctx, input }) => ctx.library.begin(input)),
  completeUpload: procedure.input(document).mutation(({ ctx, input }) => ctx.library.complete(input.documentId)),
  abandonUpload: procedure.input(document).mutation(({ ctx, input }) => ctx.library.remove(input.documentId)),
  delete: procedure.input(document).mutation(({ ctx, input }) => ctx.library.remove(input.documentId)),
  download: procedure.input(document).mutation(({ ctx, input }) => ctx.library.signedUrl(input.documentId, false)),
  thumbnail: procedure.input(document).mutation(({ ctx, input }) => ctx.library.thumbnail(input.documentId)),
  preview: procedure.input(document).mutation(({ ctx, input }) => ctx.library.signedUrl(input.documentId, true)),
  list: procedure.input(z.object({ afterId: z.string().uuid().optional(),
    cursor: z.object({ createdAt: z.iso.datetime({ offset: true }), id: z.string().uuid() }).strict().optional(),
  }).strict().refine(input => !(input.afterId && input.cursor), 'LIBRARY_INVALID_CURSOR'))
    .query(({ ctx, input }) => ctx.library.list(input.afterId, input.cursor)),
  // UI-B picker: own documents by file name, 1–100 characters, matched literally, 50 per page.
  search: procedure.input(z.object({ query: z.string().trim().min(1).max(100),
    cursor: z.object({ createdAt: z.iso.datetime({ offset: true }), id: z.string().uuid() }).strict().optional(),
  }).strict()).query(({ ctx, input }) => ctx.library.search(input.query, input.cursor)),
  segments: procedure.input(document.extend({ version: z.number().int().positive(), start: z.number().int().min(0).max(9999).default(0),
    count: z.number().int().min(1).max(50).default(1) }))
    .query(({ ctx, input }) => ctx.library.segments(input.documentId, input.version, input.start, input.count)),
  directory: procedure.input(document.extend({ version: z.number().int().positive() }))
    .query(({ ctx, input }) => ctx.library.directory(input.documentId, input.version)),
  setPurpose: procedure.input(document.extend({ purpose: z.enum(['authored', 'reference']) }))
    .mutation(({ ctx, input }) => ctx.library.purpose(input.documentId, input.purpose)),
  // LIB-2d: the browser recognises scanned PDF pages and Word images and saves only the text (off unless the server switch is on).
  recognitionEnabled: procedure.query(({ ctx }) => ctx.library.recognitionEnabled()),
  recognitionPending: procedure.query(({ ctx }) => ctx.library.recognitionPending()),
  saveRecognizedPage: procedure.input(recognitionSaveInput).mutation(({ ctx, input }) => ctx.library.saveRecognized(input)),
  failRecognizedPage: procedure.input(recognitionFailInput).mutation(({ ctx, input }) => ctx.library.failRecognized(input)),
});
