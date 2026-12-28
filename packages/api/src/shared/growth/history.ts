/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';
import { growthSummary, reviewDecideInput } from './contract';
import { GROWTH_METRICS, GROWTH_PLATFORMS } from './platforms';

const id = z.string().uuid();
const at = z.string().datetime({ offset: true });
const day = z.string().date();
const count = z.number().nonnegative().nullable();
const platform = z.enum(GROWTH_PLATFORMS);
const summary = growthSummary.shape;
const header = summary.stage.unwrap().extend({ endExclusive: day, today: day, ended: z.boolean() });
const goals = summary.goals.element.extend({ current: z.boolean(), rates: z.array(z.number()).nullable() }).array();
const envelope = { businessId: id, asOf: at };

export const historyListInput = z.object({ businessId: id, cursor: id.nullish(), direction: z.enum(['forward', 'backward']).optional() }).strict();
export const historyInput = z.object({ businessId: id, stageId: id }).strict();
export const receiptInput = historyInput.extend({
  requestId: id.optional(),
  position: z.strictObject({
    platform, positioningVersionId: id, bindingId: id.optional(), expectedVersion: z.int().positive(), expectedRevision: z.int().nonnegative(),
  }).optional(),
}).refine(input => !input.position || !!input.requestId);
export const historyList = z.object({ ...envelope, rows: header.array(), nextCursor: id.nullable() });
export const receiptPage = z.object({
  ...envelope, stage: header, goals,
  receipts: z.array(z.object({ requestId: id, stageId: id, revision: z.number().int(),
    goals: z.array(z.object({ id, platform, version: z.number().int() })) })),
});
const post = z.object({
  id, connectionId: id, accountProjectId: id.nullable(), platform, postedAt: at,
  metric: z.enum(GROWTH_METRICS), reach: count, likes: count, comments: count, shares: count,
  observedAt: z.record(z.string(), at), hasSnapshot: z.boolean(),
});
export const historyDetail = z.object({
  ...envelope, stage: header, goals, today: day, daysFrom: day, dailyTasks: z.null(),
  slots: summary.slots, days: summary.days, waiting: summary.waiting, undated: summary.undated,
  posts: post.array(),
  connections: summary.connections.element.extend({ accountProjectId: id.nullable(), consentRead: z.boolean() }).array(),
  publications: summary.publications.element.omit({ connectionId: true, jobId: true, contentVersionId: true, url: true })
    .extend({ plannedStageId: id.nullable(), actualStageId: id.nullable() }).array(),
  tries: summary.tries.element.extend({
    simulatedSource: z.boolean().nullable(), simulatedResult: z.boolean().nullable(),
    carriedOut: z.boolean().nullable(), resultPublicationId: id.nullable(), basis: reviewDecideInput.shape.basis.extend({
      watchedVideo: z.boolean().nullish(), comparedPosts: count, asOf: at.nullable(),
      facts: reviewDecideInput.shape.basis.shape.facts.nullable(),
    }).nullable(),
  }).array(),
});
export type HistoryDetail = z.infer<typeof historyDetail>;
export type ReceiptPage = z.infer<typeof receiptPage> & { obsoleteRequestId?: string };
export type StageHeader = z.infer<typeof header>;
