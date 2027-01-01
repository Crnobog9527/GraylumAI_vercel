/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';

export const POSITION_PLATFORMS = ['youtube', 'instagram', 'tiktok', 'x', 'facebook', 'threads', 'linkedin', 'pinterest', 'bluesky', 'douyin'] as const;
const id = z.string().uuid();
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const key = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
const mode = z.enum(['follow', 'adapt', 'independent']);
const assignment = z.enum(['primary', 'secondary', 'unset']);
const unique = (keys: string[]) => new Set(keys).size === keys.length;
const directions = z.array(z.string().regex(/^[a-z][a-z0-9_-]{0,63}\.[a-z][a-z0-9_-]{0,63}$/)).max(24).refine(unique);
const profile = z.strictObject({
  name: z.string().trim().min(1).max(120).optional(),
  bio: z.string().max(500).optional(),
  assignment: assignment.optional(),
  directions: directions.optional(),
}).refine(p => Object.keys(p).length > 0);
const overrides = z.strictObject({
  fields: z.array(z.strictObject({
    step: key, field: key, schema: hash, value: z.string().max(400),
  })).max(64).refine(rows => unique(rows.map(row => row.step + '.' + row.field))),
  paragraphs: z.array(z.strictObject({
    before: z.string().min(1).max(4000), after: z.string().trim().min(1).max(4000),
  })).max(16).optional(),
});
const include = z.array(id).max(32).refine(unique);
const edits = { overrides: overrides.optional(), reviewed: z.literal(true).optional() };
const change = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('read') }),
  z.strictObject({ action: z.literal('enable') }),
  z.strictObject({ action: z.literal('profile'), accountId: id,
    profile: z.union([profile, z.strictObject({ suggest: z.literal(true) }), z.strictObject({ readName: z.literal(true) })]) }),
  z.strictObject({ action: z.literal('undoBinding'), accountId: id, bindingId: id }),
  z.strictObject({ action: z.literal('undoProfile'), accountId: id, profileId: id }),
  z.strictObject({ action: z.literal('add'), platform: z.enum(POSITION_PLATFORMS),
    account: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9._:-]{0,127}$/) }),
  z.strictObject({ action: z.literal('bind'), accountId: id, mode, ...edits }),
  z.strictObject({ action: z.literal('brand'), sourceId: id, include, ...edits }),
  z.strictObject({ action: z.literal('review'), draftId: id, revisionId: id, diffHash: hash }),
  z.strictObject({ action: z.literal('workflow'), draftId: id, roundId: id, expectedSteps: z.record(key,
    z.strictObject({ version: z.int().nonnegative(), reviewVersion: z.int().nonnegative() }))
    .refine(value => Object.keys(value).length > 0 && Object.keys(value).length <= 32) }),
  z.strictObject({ action: z.literal('publish'), executionId: id, revision: z.int().nonnegative(), bodyHash: hash, include }),
]).refine(x => {
  if (x.action !== 'brand' && x.action !== 'bind') return true;
  if (x.action === 'bind' && x.mode === 'follow') return !x.overrides;
  if (!x.overrides) return x.action !== 'bind' || x.mode === 'independent';
  return !!x.reviewed && !!(x.overrides.fields.length || x.overrides.paragraphs?.length);
});
export const positionInput = z.strictObject({ businessId: id, change });
export const positionConfirm = positionInput.extend({ requestId: id, previewHash: hash });
export const positionLookup = z.strictObject({ businessId: id, requestId: id });
export const positionResult = z.strictObject({
  requestId: id, brandId: id, applied: z.int(), previousCount: z.int(), currentCount: z.int(),
});
const field = z.object({
  step: key, field: key, title: z.string(), schema: hash, profileKey: z.string().nullable(), required: z.boolean(), value: z.string(),
});
const fields = z.array(field);
const sources = z.record(z.string(), z.object({ kind: z.enum(['manual', 'inherited', 'simulated', 'authorized']), at: z.string(), ref: id }));
const account = z.object({
  id, platform: z.string(), name: z.string(), bio: z.string(), assignment, directions, sources,
  body: z.string().nullish(), canReplace: z.boolean().optional(), pendingDraftId: id.nullish(),
  authorizedName: z.string().nullable().optional(), mode: mode.nullable(), active: z.boolean(), reason: z.string().nullable(),
  profileId: id.nullable(), previousProfileId: id.nullable(), profileSeq: z.int(), bindingSeq: z.int(),
  previousBindingId: id.nullable(), bindingId: id.nullable(), sourceId: id.nullable(), basisId: id.nullable(), rootId: id.nullable(),
  overrides: z.union([overrides, z.strictObject({})]), fields,
  profileHistory: z.array(z.object({ id, seq: z.int(), at: z.string(), name: z.string(), bio: z.string(), assignment, sources, directions })),
});
export const positionView = z.object({
  businessId: id, brandId: id, intakeClosed: z.boolean().optional(), brandUnavailable: z.boolean().optional(),
  enabled: z.boolean(), revision: z.int(), fields, accounts: z.array(account),
  history: z.array(z.object({ id, draftId: id.optional(), version: z.int(), body: z.string().nullable(), fields, createdAt: z.string() })),
  goals: z.array(z.object({ platform: z.string(), id, stageId: id, bindingId: id.nullable(), brandId: id.nullable() })),
  drafts: z.array(z.object({ id })),
  previewHash: hash.optional(),
  affected: z.array(z.object({
    accountId: id, mode: mode.nullable(), fields: fields.nullable(), apply: z.boolean(), conflict: z.boolean(),
    needsReview: z.boolean().nullish(), body: z.string().nullable(), textEdited: z.array(z.string()).nullable(),
  })).optional(),
  proposal: z.object({
    name: z.string().optional(), bio: z.string().optional(), assignment: assignment.optional(), directions: directions.optional(),
    fields: fields.optional(), needsReview: z.boolean().nullish(), body: z.string().nullish(), textEdited: z.array(z.string()).nullish(),
  }).nullish(),
});
export type PositionChange = z.infer<typeof change>;
export type PositionView = z.infer<typeof positionView>;
export type PositionCommand = z.infer<typeof positionConfirm>;
export type PositionAccount = z.infer<typeof account>;
export type PositionField = z.infer<typeof field>;
