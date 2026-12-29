/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';
import { GROWTH_PLATFORMS } from './platforms';

const id = z.string().uuid();
const revision = z.number().int().positive();
const previewHash = z.string().regex(/^[a-f0-9]{64}$/);
const form = z.enum(['video', 'article', 'image_text']);
const reason = z.enum(['historical', 'pending', 'published', 'unknown', 'cancelling']).nullable();
const changedFields = z.array(z.string().max(300)).max(256);
const binding = z.strictObject({
  bindingId: id, mode: z.enum(['follow', 'adapt', 'independent']), brandId: id, effectiveId: id, revision,
});
export const workBasisKey = z.strictObject({ businessId: id, workItemId: id });
const targetRef = { targetId: id, targetRevision: revision, selectedId: id.nullable() };
const recovery = { reopen: z.boolean(), oldAvailable: z.boolean() };
const basisReview = z.strictObject({
  ...recovery, ...targetRef, workItemId: id, accountId: id, sessionId: id, manifestRevision: revision, form, batch: revision, reason,
  current: binding, proposed: binding.nullable(), version: revision.nullable(), available: z.boolean(), changedFields: changedFields.nullable(), previewHash,
});
export const preparation = z.strictObject({
  version: z.literal(1), workItemId: id, manifestRevision: revision,
  sharedReview: z.strictObject({
    ...recovery, workItemId: id, sessionId: id, manifestRevision: revision, currentId: id, proposedId: id,
    changedFields, previewHash, versions: z.record(z.string(), revision).nullable(),
  }).nullable(),
  targets: z.array(z.strictObject({
    platform: z.enum(GROWTH_PLATFORMS), form, version: revision.nullable(), targetId: id, accountId: id, publicationId: id.nullable(),
    state: z.enum(['position', 'draft', 'script', 'ready', 'locked', 'unavailable', 'media']), reason,
    confirmation: workBasisKey.extend({ ...targetRef, selectedId: id, manifestRevision: revision, batch: revision }).nullable(),
    basisReview: basisReview.nullable(),
  })).max(4),
}).refine(view => (!view.sharedReview || (view.sharedReview.workItemId === view.workItemId &&
  view.sharedReview.manifestRevision === view.manifestRevision)) &&
  new Set(view.targets.map(row => row.platform)).size === view.targets.length &&
  view.targets.every(({ targetId, accountId, form, confirmation: c, basisReview: r }) =>
    (!c || (c.targetId === targetId && c.workItemId === view.workItemId && c.manifestRevision === view.manifestRevision)) &&
    (!r || (r.targetId === targetId && r.workItemId === view.workItemId && r.form === form &&
      r.accountId === accountId && r.manifestRevision === view.manifestRevision))));
const confirm = workBasisKey.extend({ requestId: id, manifestRevision: revision, previewHash, confirmed: z.literal(true) });
export const workBasisCommand = z.discriminatedUnion('scope', [
  confirm.omit({ previewHash: true }).extend({ scope: z.literal('reopen'), deletedSessionId: id }),
  confirm.extend({ scope: z.literal('shared') }),
  confirm.extend({ scope: z.literal('target'), ...targetRef, fields: z.strictObject({ body: z.string().trim().min(1).max(20000).optional() }) }),
]);
export const cancelAttempt = workBasisKey.extend({ requestId: id, publicationId: id, revision });
export const resolveAttempt = cancelAttempt.extend({ event: z.enum(['unknown', 'published', 'failed', 'cancelled']) });
export const cancelledRequest = z.strictObject({ publicationId: id, revision });
export const sharedBasisResult = z.strictObject({ manifestRevision: revision, sessionId: id });
export const platformBasisResult = z.strictObject({ manifestRevision: revision, versionId: id, revision });
export type Preparation = z.infer<typeof preparation>;
export type WorkBasisCommand = z.infer<typeof workBasisCommand>;
export const basisDetailKey = workBasisKey.extend({ targetId: id.nullable(), previewHash });
const text = z.string().max(20000).nullable();
export const basisDetail = z.strictObject({
  workItemId: id, targetId: id.nullable(), previewHash,
  changes: z.array(z.strictObject({ field: z.string().max(300), before: text, after: text })).max(256),
});
export type BasisDetailKey = z.infer<typeof basisDetailKey>;
export type BasisDetail = z.infer<typeof basisDetail>;

export const platformHistoryKey = workBasisKey.extend({ targetId: id, version: revision });
export const platformHistory = z.strictObject({
  workItemId: id, targetId: id, version: revision,
  content: z.strictObject({
    versionId: id.optional(), title: z.string().min(1).max(320), body: z.string().min(1).max(40000), description: z.string().max(10000),
    status: z.enum(['draft', 'final']), simulated: z.boolean(),
  }).nullable(),
});
export type PlatformHistoryKey = z.infer<typeof platformHistoryKey>;
export type PlatformHistory = z.infer<typeof platformHistory>;

// Only forward fields needed to make the decision. Keep session and binding identifiers internal.
export const legacyPreview = z.object({
  businessId: id, workItemId: id, previewHash, originalTitle: z.string().nullable(),
  plannedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(), platform: z.string(), form: z.string().nullable(),
  reason: z.enum(['legacy-platform', 'history-locked', 'plan-history', 'source-changed', 'unknown-title',
    'unknown-form', 'content-history', 'conversation-history']).nullable(),
}).refine(data => data.reason !== null || (!!data.originalTitle && form.safeParse(data.form).success &&
  z.enum(GROWTH_PLATFORMS).safeParse(data.platform).success));
export const legacyConfirm = workBasisKey.extend({ confirmed: z.literal(true), previewHash, requestId: id });
export type LegacyPreview = z.infer<typeof legacyPreview>;
export type LegacyConfirm = z.infer<typeof legacyConfirm>;
