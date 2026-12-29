/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { fullReceipt } from './workCanvas';
import { z } from 'zod';
import { GROWTH_PLATFORMS } from './platforms';

const id = z.string().uuid();
const day = z.iso.date();
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const platform = z.enum(GROWTH_PLATFORMS);
const zone = z.string().regex(/^[A-Za-z0-9_+/-]{1,64}$/);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const revision = z.int().nonnegative();
const scope = z.strictObject({ businessId: id, workItemId: id });
const bounded = (s: string) => new TextEncoder().encode(s).length <= 200000;

export const scheduleLookup = scope.extend({ requestId: id });
export const scheduleWindow = scope.partial({ workItemId: true }).extend({ from: day, to: day, after: id.optional(), simulation: z.literal(true).optional() })
  .refine(p => p.to > p.from && Date.parse(p.to) - Date.parse(p.from) <= 42 * 86400000);

const wall = z.strictObject({ day: day.nullable(), time: time.nullable(), offset: z.int().min(-840).max(840).nullable() })
  .refine(p => (p.time === null && p.offset === null) || (p.time !== null && p.day !== null && p.offset !== null));
const field = (max: number) => z.string().max(max).refine(s => s.trim() !== '' && !s.includes('\0')).nullable().optional();
const overrides = z.strictObject({ title: field(160), description: field(5000) });
const change = z.strictObject({
  targetId: id, revision, token: digest, adopt: z.boolean(), action: z.enum(['save', 'discard']),
  schedule: wall.nullable(), overrides,
}).refine(p => p.action === 'discard' ? p.schedule === null && !Object.keys(p.overrides).length : p.schedule !== null);
const proposal = scope.extend({
  manifestRevision: revision.positive(), today: day, zone,
  changes: z.array(change).min(1).max(4).refine(rows => new Set(rows.map(r => r.targetId)).size === rows.length),
});
export const schedulePreview = proposal.refine(p => bounded(JSON.stringify(p)));
export const scheduleSave = proposal.extend({ previewHash: digest, requestId: id }).refine(p => bounded(JSON.stringify(p)));

export const scheduleRecovery = scheduleLookup.extend({ targetId: id });
export const scheduleConfirm = scheduleRecovery.extend({
  confirmed: z.literal(true), manifestRevision: revision.positive(), targetRevision: revision.positive(),
  selectedId: id, batch: revision.positive(),
  schedule: z.strictObject({ draftId: id, revision: revision.positive(), token: digest }),
});
export const scheduleAcknowledgement = z.strictObject({ publicationId: id });
export const scheduleOutcome = fullReceipt.refine(r => r.kind === 'schedule').nullable();
const simulation = z.strictObject({
  receipt: scheduleOutcome,
  preview: z.strictObject({
    draftId: id, selectedId: id, targetRevision: revision.positive(), body: z.string().min(1).max(20000),
    assets: revision.max(20), form: z.enum(['video','article','image_text']),
  }).nullable(),
});
const conflicts = z.array(z.enum(['draft', 'snapshot', 'unknown', 'job']));
const source = z.strictObject({ title: z.string().nullable(), description: z.string().nullable() });
const row = z.strictObject({
  simulation: simulation.optional(),
  manifestRevision: revision.positive(), targetId: id, platform, batch: revision.positive(), revision, token: digest,
  active: z.boolean(), locked: z.boolean(), stale: z.boolean(), selected: z.boolean(),
  changes: z.array(z.enum(['version', 'assets', 'binding', 'sources', 'zone'])),
  oldVersion: revision.nullable(), version: revision.nullable(), oldZone: zone.nullable(),
  oldSchedule: wall, oldOverrides: overrides, oldSource: source, source,
  schedule: wall.nullable(), overrides, instant: z.iso.datetime({ offset: true }).nullable(), conflicts,
  missing: z.array(z.enum(['position', 'final', 'script', 'copy', 'title', 'slides', 'video', 'time', 'past', 'basis'])),
});
export const scheduleResult = z.strictObject({
  canSimulate: z.boolean().optional(), today: day, zone, next: id.nullable(),
  works: z.array(z.strictObject({ workItemId: id, title: z.string() })).max(50),
  events: z.array(z.strictObject({
    workItemId: id, targetId: id, title: z.string(), platform, day, time: time.nullable(), conflicts,
    publicationId: id.optional(), status: z.enum(['pending','unknown','published','cancelling']).optional(),
  })),
  rows: z.array(row).max(4),
});
export const scheduleReview = z.strictObject({ rows: z.array(row).min(1).max(4), previewHash: digest });
export const scheduleReceipt = z.strictObject({
  workItemId: id, items: z.array(z.strictObject({ targetId: id, id, revision: revision.positive(), state: z.enum(['active', 'discarded']) })).min(1).max(4),
});
export type ScheduleRow = z.output<typeof row>;
export type ScheduleWall = z.output<typeof wall>;
export type ScheduleChange = z.output<typeof change>;
export type ScheduleProposal = z.output<typeof proposal>;
export type ScheduleData = z.output<typeof scheduleResult>;
