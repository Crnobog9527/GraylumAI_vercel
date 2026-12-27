/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';
import { GROWTH_PLATFORMS } from './platforms';

const id = z.string().uuid();
const day = z.iso.date();
const zone = z.string().regex(/^[A-Za-z0-9_+/-]{1,64}$/);
const key = z.string().min(1).max(256);
const revision = z.int().positive().max(999999999999999);
const priority = z.enum(['P0', 'P1', 'P2']);
const count = z.int().nonnegative();
const totals = z.tuple([count, count]).refine(([total, done]) => done <= total);
const task = z.strictObject({
  taskKey: key, label: z.string().max(200).nullable(),
  node: z.enum(['start', 'final', 'schedule', 'publish', 'review']),
  platforms: z.array(z.enum(GROWTH_PLATFORMS)).min(1).max(4).refine(p => new Set(p).size === p.length),
  revision, slotId: id.nullable(), workId: id.nullable(), publicationId: id.nullable(), stageId: id.nullable(),
  dueOn: day.nullable(), auto: priority, manual: priority.nullable(),
  reason: z.enum(['imminent', 'soon', 'steps', 'later', 'no_date']), remaining: z.int().positive(),
  status: z.enum(['open', 'failed', 'paused', 'unknown', 'await_review', 'done']),
  simulated: z.boolean(), occurredAt: z.iso.datetime({ offset: true }).nullable(),
}).refine(t => (t.status === 'done') === !!t.occurredAt && (t.node === 'start' ? !!t.slotId : !!t.workId)
  && (!['publish', 'review'].includes(t.node) || !!t.publicationId));

export const dayList = z.strictObject({
  businessId: id, day, zone, recorded: z.boolean(), global: totals, selected: totals, simulated: totals,
  tasks: z.array(task).max(600),
}).refine(data => {
  if (new Set(data.tasks.map(t => t.taskKey)).size !== data.tasks.length) return false;
  return [false, true].every(simulated => {
    const rows = data.tasks.filter(t => t.simulated === simulated);
    const [total, done] = simulated ? data.simulated : data.selected;
    return rows.length === total && rows.filter(t => t.status === 'done').length === done;
  }) && data.global[0] >= data.selected[0] && data.global[1] >= data.selected[1];
});
const scope = { businessId: id, requestId: id, day, zone };
export const dayCommand = z.discriminatedUnion('op', [
  z.strictObject({ ...scope, op: z.literal('sync') }),
  z.strictObject({ ...scope, op: z.literal('priority'), taskKey: key, revision, level: priority.nullable() }),
]);
export const dayReceipt = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('sync'), day }),
  z.strictObject({ op: z.literal('priority'), day, revision }),
]);

export type DayCommand = z.infer<typeof dayCommand>;
export type DayList = z.infer<typeof dayList>;
export type DayTask = z.infer<typeof task>;

/** Each applicable requirement has equal weight. Views and impressions stay on the goal card. */
export function routeProgress(steps: ReadonlyArray<{ done: number; total: number; skipped?: boolean }>) {
  const active = steps.filter(s => !s.skipped && s.total > 0);
  if (!active.length) return null;
  const ratio = active.reduce((sum, s) => sum + Math.min(1, Math.max(0, s.done / s.total)), 0) / active.length;
  return { percent: Math.floor(100 * ratio), denominator: active.length };
}
