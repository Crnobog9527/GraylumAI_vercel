/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// A view is a claim, never access authority.
import { z } from 'zod';
import { GROWTH_PLATFORMS } from '../growth/platforms';

const id = z.string().uuid();
const revision = z.int().positive();
const platform = z.enum(GROWTH_PLATFORMS);
const common = { businessId: id, segmentId: id };
export const goalView = z.strictObject({ businessId: id.toLowerCase(), view: z.union([platform, z.literal('all')]) });
export type GoalView = z.infer<typeof goalView>;
const goal = goalView.extend({
  entry: z.literal('goal'), node: z.literal('goal'), stageId: id.nullable(),
  seenGoalRevision: revision.nullable(),
});
const report = z.strictObject({
  ...common, entry: z.literal('report'), node: z.literal('chapter'), projectId: id, chapterId: id, seenChapterRevision: revision,
});
// The server determines which edition applies. A platform without its own edition sees the general one.
const edition = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('general'), revision }),
  z.strictObject({ kind: z.literal('specific'), platform, revision }),
]);
const work = { ...common, entry: z.literal('work'), projectId: id, workItemId: id, seenEdition: edition };
const writing = z.strictObject({ ...work, node: z.enum(['title','description','script','cover']) });
const shot = z.strictObject({ ...work, node: z.literal('shot'), shotId: id });

export const coachScope = z.union([goal, report, writing, shot]);
export type CoachScope = z.infer<typeof coachScope>;

// Only a trusted resolver can supply actor/session and current account ownership. Resolve the latest active
// goal binding on the server for each use. The client cannot choose that binding or provide an authorization revision.
export type ResolvedCoachScope = {
  actorId: string;
  sessionId: string;
  scope: CoachScope;
} & ({ purpose:'goal'; accountProjectId:string; scope:z.infer<typeof goal> }
   | { purpose:'report'; scope:z.infer<typeof report> }
   | { purpose:'work'; scope:z.infer<typeof writing> | z.infer<typeof shot> });
