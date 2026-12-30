/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';
import { TRY_VARIABLES } from './contract';
import { GROWTH_PLATFORMS } from './platforms';

const id = z.string().uuid();
const platform = z.enum(GROWTH_PLATFORMS);
const day = z.iso.date();
const count = z.int().nonnegative();
const version = z.int().positive();
const unique = (values: string[]) => new Set(values).size === values.length;
const platforms = z.array(platform).max(4).refine(unique);
const text = (limit: number) => z.string().refine(t => !!t.trim() && Array.from(t).length <= limit).nullable();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const amount = count.max(1_000_000_000);
const weeks = z.array(amount).length(4);
const fields = z.strictObject({
  title: text(200), direction: text(80), plannedOn: day, reminderEnabled: z.boolean(), platforms: platforms.min(1),
});
const change = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('add'), slotId: id, revision: z.literal(0), slot: fields }),
  z.strictObject({ op: z.literal('edit'), slotId: id, revision: version, slot: fields }),
  z.strictObject({ op: z.enum(['skip', 'reopen']), slotId: id, revision: version }),
]);
const goal = z.union([
  z.strictObject({ platform, version, total: amount }),
  z.strictObject({ platform, version: z.literal(0), weeks: weeks.refine(v => v.some(Boolean)) }),
]);
const stage = { businessId: id, stageId: id, revision: version, planRevision: count };
const batch = {
  ...stage, changes: z.array(change).min(1).max(100).refine(rows => unique(rows.map(r => r.slotId))),
  goals: z.array(goal).max(4).refine(rows => unique(rows.map(r => r.platform))).optional(),
};
const undo = { businessId: id, undoOf: id };
const direct = { businessId: id, workId: id, revision: version, reminderOn: day.nullable() };
const confirmation = { requestId: id, previewHash: hash, trialIds: z.array(id).max(100).refine(unique) };
export const planKey = z.strictObject({ businessId: id, stageId: id });
export const planLookup = z.strictObject({ businessId: id, requestId: id });
export const planIntent = z.union([z.strictObject(batch), z.strictObject(undo), z.strictObject(direct)]);
export const planConfirmation = z.union([
  z.strictObject({ ...batch, ...confirmation }), z.strictObject({ ...undo, ...confirmation }),
  z.strictObject({ ...direct, ...confirmation }),
]);

const time = { today: day, zone: z.string().min(1).max(64) };
const row = {
  ...fields.shape, slotId: id, revision: version, workId: id.nullable(), state: z.enum(['open', 'taken', 'removed', 'skipped']),
};
export const planCalendar = z.strictObject({
  ...stage, ...time, lastChange: id.nullable(),
  goals: z.array(z.strictObject({ platform, version, weeks, ready: z.boolean() })).max(4),
  days: z.array(z.strictObject({ day, weekend: z.boolean(), commitments: count, reminders: count, platforms })).length(28),
  slots: z.array(z.strictObject({
    ...row, effective: z.boolean(),
    publications: z.array(z.strictObject({
      platform, simulated: z.boolean(),
      status: z.enum(['preparing', 'scheduled', 'pending', 'cancelling', 'unknown', 'published', 'failed', 'cancelled']),
    })).max(4).optional(),
    reason: z.enum(['removed', 'skipped', 'protected', 'reconfirm', 'unavailable', 'reminder_only']).nullable(),
  })).max(200),
});
const scope = { stageId: id.nullable(), revision: version.nullable(), planRevision: count.nullable() };
export const planReview = z.strictObject({
  ...scope, ...time, businessId: id, previewHash: hash, undoOf: id.nullable(),
  changes: z.array(z.strictObject({ ...row, remove: z.boolean() })).max(100),
  trials: z.array(z.strictObject({ id, slotId: id, platform, variable: z.enum(TRY_VARIABLES) })).max(100),
  goals: z.array(z.strictObject({ platform, weeks })).max(4),
  reminder: z.strictObject({ workId: id, before: day.nullable(), after: day.nullable() }).nullable(),
});
export const planReceipt = z.strictObject({ ...scope, changeId: id, reminderRevision: version.nullable() });
export type PlanCalendar = z.infer<typeof planCalendar>;
export type PlanReview = z.infer<typeof planReview>;
export type PlanIntent = z.infer<typeof planIntent>;
export type PlanConfirmation = z.infer<typeof planConfirmation>;
export type PlanChange = z.infer<typeof change>;
export type PlanFields = z.infer<typeof fields>;
export const planDirect = z.strictObject({ ...direct, ...time, lastChange: id.nullable() });
export type PlanDirect = z.infer<typeof planDirect>;
