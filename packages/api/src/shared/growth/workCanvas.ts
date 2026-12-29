/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';
import { workSource } from './contract';
import { preparation, workBasisKey } from './workBasis';
import { GROWTH_PLATFORMS } from './platforms';

const id = z.string().uuid();
const revision = z.number().int().positive();
const count = z.number().int().nonnegative();
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const platform = z.enum(GROWTH_PLATFORMS);
const form = z.enum(['video', 'article', 'image_text']);
const field = z.enum(['title', 'description', 'body']);
const unique = (items: string[]) => new Set(items).size === items.length;
const fields = z.array(field).max(3).refine(unique);
const title = z.string().trim().min(1).max(160);
const body = z.string().trim().min(1).max(20000);
const description = z.string().trim().max(5000);
const patch = z.strictObject({ title, description, body }).partial();
const asset = z.strictObject({
  id, version: revision, accessRevision: revision, order: revision.max(20), usage: z.enum(['slide', 'finished_video']),
  source: z.literal('library'), accountId: id, platform,
});
const assets = z.array(asset).max(20).refine(items =>
  unique(items.map(item => item.id)) && items.every((item, index) => item.order === index + 1));
const withdraw = z.strictObject({ tryId: id, revision });
const source = { bodyId: id.nullable(), copyId: id.nullable() };
const target = { targetId: id, targetRevision: revision, selectedId: id.nullable() };
const choice = { platform, targetRevision: count, goalId: id.nullable(), bindingId: id };
const attempt = z.strictObject({
  publicationId: id, platform, batch: revision, kind: z.enum(['schedule', 'submit']), simulated: z.literal(true),
  confirmedAt: z.string(), scheduledAt: z.string().nullable(), state: z.enum(['pending', 'unknown', 'published', 'failed', 'cancelled']),
  cancelRequestedAt: z.string().nullable(), resolvedAt: z.string().nullable(),
});
export const attemptPage = z.strictObject({ attempts: z.array(attempt).max(50), more: z.boolean() });
export const attemptKey = workBasisKey.extend({ prior: id });
export const receiptKey = workBasisKey.extend({ publicationId: id });
export const targetReceipt = attempt.extend({
  snapshotId: id, revision, workItemId: id, targetId: id, accountId: id, versionId: id, form,
  localTime: z.string().nullable(), zone: z.string().nullable(),
  lockReason: z.enum(['pending', 'unknown', 'published', 'cancelling']).nullable(),
});
export const fullReceipt = z.union([
  targetReceipt.extend({ contentUnavailable: z.literal(true) }),
  targetReceipt.extend({ bindingId: id, brandId: id, title, description, body, assets, sharedBodyId: id.nullable(), sharedCopyId: id.nullable() }),
]);
const detail = z.strictObject({
  ...target, bindingId: id, goalId: id.nullable(), withdraw: withdraw.nullable(),
  content: z.strictObject({
    title, description, body, assets, manual: fields, outdated: fields, inherited: fields,
    simulated: z.boolean(), status: z.enum(['draft', 'final']),
  }).nullable(),
  offer: z.strictObject({ eligible: fields, previewHash: hash }).nullable(),
  canFork: z.boolean(), canReplaceMedia: z.boolean(), final: z.boolean(),
  media: z.array(z.strictObject({ asset, name: z.string().max(1024).nullable() })).max(50),
});
export const workCanvas = workBasisKey.extend({
  source: workSource.nullish(),
  view: preparation, title, originalTitle: z.string().min(1).max(200), primary: platform, form, direction: z.string().nullable(),
  reopenShared: id.nullable(), receipts: attemptPage,
  shared: z.strictObject({
    ...source, bodyVersion: revision.nullable(), copyVersion: revision.nullable(), needsRoot: z.boolean(), previewHash: hash,
    simulated: z.boolean(), title: title.nullable(), description: description.nullable(), body: body.nullable(),
  }).nullable(),
  details: z.array(detail).max(4),
  choices: z.array(z.strictObject({
    ...choice, form: form.nullable(), allowed: z.boolean(), mode: z.enum(['follow', 'adapt', 'independent']),
  })).max(4),
}).refine(c => c.view.workItemId === c.workItemId && c.details.length === c.view.targets.length &&
  unique([...c.choices, ...c.view.targets].map(t => t.platform)) && unique(c.details.map(t => t.targetId)) &&
  c.view.targets.every((t, i) => {
    const d = c.details[i];
    const conf = t.confirmation;
    return t.targetId === d.targetId && (!conf || (conf.businessId === c.businessId && conf.selectedId === d.selectedId &&
      conf.targetRevision === d.targetRevision)) && (!d.content || d.selectedId) &&
      [...d.media.map(m => m.asset), ...d.content?.assets ?? []].every(v => v.accountId === t.accountId && v.platform === t.platform);
  }));

const cmd = workBasisKey.extend({ requestId: id, manifestRevision: revision });
const syncRow = z.strictObject({ ...target, fields, keep: fields }).refine(r =>
  r.fields.length + r.keep.length === 3 && unique([...r.fields, ...r.keep]));
export const newWork = z.strictObject({
  businessId: id, title, primary: platform, forms: z.partialRecord(platform, form), slotId: id.optional(),
}).refine(v => v.forms[v.primary] && Object.entries(v.forms).every(([p, f]) =>
  p === 'x' || f === 'video' || (p === 'instagram' && f === 'image_text')));
export const startCanvas = z.strictObject({ work: newWork, previewHash: hash, requestId: id });
export const startPreview = z.object({
  businessId: id, primary: platform, title, originalTitle: z.string().max(200), previewHash: hash,
  plannedOn: z.string().nullable(), direction: z.string().nullable(), slotId: id.nullable(),
  targets: z.array(z.object({ platform, form, mode: z.enum(['follow', 'adapt', 'independent']) })).min(1).max(4),
});
export const canvasCommand = z.discriminatedUnion('op', [
  cmd.extend({ op: z.literal('target'), ...choice, active: z.boolean(), form, withdraw: withdraw.optional() }),
  cmd.extend({ op: z.literal('save'), ...target, action: z.enum(['edit', 'simulate', 'fork', 'final', 'restore', 'undo']),
    fields: patch, assets: assets.optional(), sourceId: id.optional(),
  }).refine(c => (['restore', 'undo'].includes(c.action) === !!c.sourceId) &&
    (['edit', 'fork'].includes(c.action) || (!c.assets && !Object.keys(c.fields).length))),
  cmd.extend({ op: z.literal('shared'), previewHash: hash, fields: patch.refine(f => Object.keys(f).length > 0) }),
  cmd.extend({ op: z.literal('promote'), targetId: id.nullable(), previewHash: hash,
    fields: z.union([z.tuple([z.literal('generate')]), fields.refine(items => items.length > 0)]),
  }).refine(c => (c.targetId === null) === (c.fields[0] === 'generate')),
  cmd.extend({ op: z.literal('sync'), ...source, targets: z.array(syncRow).min(1).max(4).refine(rows => unique(rows.map(t => t.targetId))) }),
  cmd.extend({ op: z.literal('confirm'), ...target, selectedId: id, batch: revision, kind: z.literal('submit'), confirmed: z.literal(true) }),
  cmd.extend({ op: z.literal('derive'), targetId: id, targetRevision: revision, versionId: id, action: z.enum(['copy', 'angle', 'split']),
    child: z.strictObject({ primary: platform, title, forms: z.partialRecord(platform, form), previewHash: hash }),
  }),
]);
export const createdWork = z.strictObject({ workItemId: id });
const saved = z.strictObject({ versionId: id, revision });
export const canvasResults = {
  target: z.strictObject({ targetId: id, revision, manifestRevision: revision }),
  save: saved, promote: z.strictObject(source), shared: z.strictObject(source),
  sync: z.strictObject({ versions: z.array(saved.extend({ targetId: id })).min(1).max(4) }),
  confirm: z.strictObject({ publicationId: id }), derive: createdWork,
};
export type CanvasData = z.infer<typeof workCanvas>;
export type CanvasCommand = z.infer<typeof canvasCommand>;
export type CanvasResult = z.infer<(typeof canvasResults)[keyof typeof canvasResults]>;
export type WorkStart = z.infer<typeof newWork>;
export type StartPreview = z.infer<typeof startPreview>;
export type AttemptPage = z.infer<typeof attemptPage>;
export type TargetReceipt = z.infer<typeof fullReceipt>;
