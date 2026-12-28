/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';
import { historyDetail, historyInput } from './history';
import { GROWTH_PLATFORMS } from './platforms';
import { addDays } from './calendar';

const platform = z.enum(GROWTH_PLATFORMS);
const id = z.string().uuid();
const day = z.string().date();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const choice = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.enum(['keep', 'omit', 'suggested']) }),
  z.strictObject({ mode: z.literal('custom'), total: z.int().min(10).max(1_000_000_000).multipleOf(10) }),
]);
const item = z.strictObject({
  plannedOn: day, title: z.string().trim().min(1).max(200),
  platforms: platform.array().min(1).max(4).refine(rows => new Set(rows).size === rows.length),
});
export const transitionCommand = historyInput.extend({
  requestId: id, number: z.int().min(2).max(100), today: day, timeZone: z.string().min(1).max(64), startsOn: day,
  previewHash: hash, choices: z.partialRecord(platform, choice), plan: item.array().min(1).max(100).nullable(),
}).refine(p => {
  const active = GROWTH_PLATFORMS.filter(k => p.choices[k] && p.choices[k]?.mode !== 'omit');
  return active.length > 0 && p.startsOn >= p.today && p.startsOn <= addDays(p.today, 60) &&
    (!p.plan || p.plan.every(x => x.plannedOn >= p.startsOn && x.plannedOn <= addDays(p.startsOn, 27)
      && x.platforms.every(k => active.includes(k))));
});
const option = z.object({
  goalId: id.nullable(), bindingId: id.nullable(), target: z.int().nullable(), actual: z.number().nullable(), complete: z.boolean(),
  reason: z.enum(['no_goal', 'incomplete', 'no_plan', 'after_hit', 'few', 'rise', 'low', 'steady']),
  span: z.int().min(1).max(4).nullable(), sample: z.int(), outliers: z.int(), typical: z.number().nullable(),
  baseline: z.int().nullable(), suggested: z.int().nullable(), frequency: z.int(),
});
const gone = z.object({ unavailable: z.literal(true) });
const previous = z.object({
  previousId: id, revision: z.int(), planRevision: z.int(), asOf: z.string().datetime({ offset: true }), version: z.literal(1),
  rows: z.partialRecord(platform, z.union([gone, option.extend({
    mode: z.enum(['keep', 'omit', 'custom', 'suggested']), total: z.int().optional(),
  })])), items: z.int().nullable(),
});
export const transitionDetail = historyDetail.extend({
  transition: z.object({
    previous: z.union([gone, previous]).nullable(), nextId: id.nullable(), nextRequest: id.nullable(),
    options: z.partialRecord(platform, option), previewHash: hash.nullable(),
  }),
});
export const transitionResult = z.strictObject({ stageId: id, created: z.boolean() });
export type TransitionDetail = z.infer<typeof transitionDetail>;
export type TransitionCommand = z.infer<typeof transitionCommand>;
export type StageOption = z.infer<typeof option>;
