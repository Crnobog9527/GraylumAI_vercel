/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';
import { GROWTH_METRICS, GROWTH_PLATFORMS } from './platforms';
import { PUBLICATION_STATES } from './publications';
import { TRY_OUTCOMES } from './lessons';

/**
 * GROWTH-LOOP contract v2 (docs/launch/implementation/GROWTH_LOOP_CONTRACT.md): what the new workspace sends and receives for
 * goals, plan slots, publications, review decisions and lessons. Every write carries `requestId`: the same id with the same content
 * returns the first result, with other content it is refused. Every write also names the version it was decided on.
 */
export const GROWTH_CONTRACT_VERSION = 2;
// Only the write contract changed. Old and new clients read the same summary.
const SUMMARY_VERSION = 1;

const id = z.string().uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const at = Date.parse(value + 'T00:00:00Z');
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(value);
});
const platform = z.enum(GROWTH_PLATFORMS);
const revision = z.number().int().min(0);
const text = (max: number) => z.string().trim().min(1).max(max);
const write = { requestId: id, businessId: id };
const httpsUrl = z.string().url().max(2048).startsWith('https://');
const unique = (values: readonly string[]) => new Set(values).size === values.length;

export const GOAL_SOURCES = ['suggested', 'own_history', 'user', 'revision'] as const;
export const goalsAcceptInput = z.object({
  ...write,
  stage: z.object({
    number: z.number().int().min(1).max(100), startsOn: day, timeZone: text(64),
    /** 0 = the stage does not exist yet. */
    expectedRevision: revision,
  }).strict(),
  /** Only the platforms that change. A total of 0 takes the platform out from the open week on, which the user confirms like any goal. */
  goals: z.array(z.object({
    platform, weeks: z.array(z.number().int().min(0).max(1_000_000_000)).length(4),
    /** 0 = this platform has no goal in this stage yet. */
    expectedVersion: revision,
    source: z.enum(GOAL_SOURCES),
    /** The finalized positioning the goal was made from. Nothing, or one that is no longer the current one: `GROWTH_POSITIONING_REQUIRED`. */
    positioningVersionId: id.nullable(), bindingId: id.optional(), reconfirm: z.literal(true).optional(),
  }).strict()).min(1).max(GROWTH_PLATFORMS.length).refine(rows => unique(rows.map(row => row.platform))),
}).strict();

const slotFields = z.object({
  platforms: z.array(platform).min(1).max(GROWTH_PLATFORMS.length).refine(unique),
  plannedOn: day, direction: text(80).nullable(), title: text(200).nullable(),
}).strict();
export const slotsSaveInput = z.object({
  ...write, stageId: id, expectedPlanRevision: revision,
  changes: z.array(z.discriminatedUnion('op', [
    z.object({ op: z.literal('add'), slotId: id, slot: slotFields }).strict(),
    z.object({ op: z.literal('edit'), slotId: id, slot: slotFields }).strict(),
    z.object({ op: z.literal('skip'), slotId: id }).strict(),
    z.object({ op: z.literal('reopen'), slotId: id }).strict(),
  ])).min(1).max(100).refine(rows => unique(rows.map(row => row.slotId))),
}).strict();

/** Binds an existing work to a slot. One slot has one work and one work has one slot; a second click returns the same work. */
export const slotTakeInput = z.object({ ...write, slotId: id, workItemId: id, expectedRevision: revision }).strict();

export const startWorkInput = z.object({
  ...write, slotId: id, expectedRevision: revision, title: text(160), platform, bindingId: id.optional(),
}).strict();

export const simulateScriptInput = z.object({ ...write, slotId: id, workItemId: id }).strict();
export const simulationReceiptInput = z.object({ businessId: id, publicationId: id }).strict();
export const simulationReceiptResult = z.object({
  contentVersion: z.number().int().positive(), copyVersion: z.number().int().positive(),
}).strict();

export const simulatePublicationInput = z.object({
  ...write, slotId: id, workItemId: id, platform, contentVersionId: id, copyVersionId: id,
}).strict();

export const publicationRecordInput = z.discriminatedUnion('source', [
  /** One publication per target of an existing publish job; safe to repeat at any time.
   *  `contentVersionId`: the saved text that was sent. */
  z.object({ ...write, source: z.literal('job'), jobId: id, contentVersionId: id.nullable() }).strict(),
  /** The user published it outside Graylum and says so. */
  z.object({ ...write, source: z.literal('manual'), workItemId: id, connectionId: id,
    publishedAt: z.string().datetime({ offset: true }), url: httpsUrl.nullable(), contentVersionId: id.nullable() }).strict(),
]);
/** `postId: null` takes the post off again. `reason` is required when a post moves from one publication to another. */
export const publicationAttachInput = z.object({
  ...write, publicationId: id, postId: id.nullable(), expectedRevision: revision, reason: text(200).nullable(),
}).strict();

export const TRY_VARIABLES = ['opening', 'title', 'cover', 'ending', 'length', 'topic', 'format', 'time', 'direction', 'other'] as const;
/** Where a number came from; shown beside it, never merged. */
export const EVIDENCE_SOURCES = ['platform', 'computed', 'screenshot', 'user'] as const;
// Keep these wording rules in sync with growth_has_figures.
const countWords = /(?!千万别|万一)[零〇一二两兩三四五六七八九十百千万萬亿億壹贰貳叁參肆伍陆陸柒捌玖拾佰仟]{2,}/u;
const metricWords = /[百千万萬亿億]分之|[破超达達][百千万萬亿億]|[零〇一二两兩三四五六七八九十百千万萬亿億](%|倍|播放|评论|点赞|转发|展示)|[零〇二两兩三四五六七八九十百千万萬亿億](次|条|條)/u;
const englishCounts = new RegExp(
  String.raw`\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|` +
  String.raw`thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|` +
  String.raw`hundred|thousand|million|billion)[\s-]+(hundred|thousand|million|billion|percent|` +
  String.raw`views?|likes?|comments?|shares?|impressions?|plays?|followers?)\b`, 'iu',
);
const lastingText = (max: number) => text(max).refine(value => {
  const normalized = value.normalize('NFKC');
  return !/\p{Nd}/u.test(normalized) && !countWords.test(normalized) && !metricWords.test(normalized) && !englishCounts.test(normalized);
}, { message: 'GROWTH_INPUT_INVALID' });
export const reviewDecideInput = z.object({
  ...write,
  /** The publication whose numbers the advice is about. */
  publicationId: id, expectedPublicationRevision: revision, variable: z.enum(TRY_VARIABLES),
  /** What to do next time, in general words: no original title and no numbers, because it outlives the work. */
  change: lastingText(300), metric: lastingText(40),
  basis: z.object({
    watchedVideo: z.literal(false), comparedPosts: z.number().int().min(0).max(1000), asOf: z.string().datetime({ offset: true }),
    facts: z.array(z.object({ name: text(40), value: z.number().finite().nullable(), source: z.enum(EVIDENCE_SOURCES) }).strict()).max(20),
  }).strict(),
  decision: z.enum(['accepted', 'rejected']),
  /** Accepted advice names the exact next step: a plan slot or a work. */
  target: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('slot'), id, expectedRevision: revision, contentVersionId: id.nullable(), copyVersionId: id.nullable() }).strict(),
    z.object({ kind: z.literal('work'), id, contentVersionId: id.nullable(), copyVersionId: id.nullable() }).strict(),
  ]).nullable(),
  /** The lesson this try tests again; null starts a new one. */
  lessonId: id.nullable(),
}).strict().refine(value => value.decision === 'accepted' ? value.target !== null : value.target === null && value.lessonId === null,
  { message: 'GROWTH_TRY_TARGET_REQUIRED' });
export const trySettleInput = z.object({
  ...write, tryId: id, expectedRevision: revision,
  result: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('withdrawn') }).strict(),
    /** `publicationId` is the next work's publication the result was read from. Not carried out = always insufficient. */
    z.object({ kind: z.literal('settled'), carriedOut: z.boolean(), publicationId: id.nullable(), outcome: z.enum(TRY_OUTCOMES) }).strict()
      .refine(value => value.outcome === 'insufficient' || (value.carriedOut && value.publicationId !== null)),
  ]),
}).strict();

export const lessonSaveInput = z.object({
  ...write,
  change: z.discriminatedUnion('op', [
    z.object({ op: z.literal('add'), lessonId: id, platform: platform.nullable(), statement: lastingText(300) }).strict(),
    z.object({ op: z.literal('edit'), lessonId: id, expectedRevision: revision, statement: lastingText(300) }).strict(),
    z.object({ op: z.literal('choose'), lessonId: id, expectedRevision: revision, choice: z.enum(['auto', 'on', 'off']) }).strict(),
    z.object({ op: z.literal('remove'), lessonId: id, expectedRevision: revision }).strict(),
  ]),
}).strict();

/** Stable error codes. A conflict comes with nothing changed: read the summary again and show the user what is different. */
export const GROWTH_ERRORS = [
  'GROWTH_INPUT_INVALID', 'GROWTH_NOT_FOUND', 'GROWTH_OFF', 'GROWTH_REQUEST_REUSED', 'GROWTH_VERSION_CONFLICT',
  'GROWTH_MEMBERSHIP_REQUIRED', 'GROWTH_POSITIONING_REQUIRED',
  'GROWTH_STAGE_OVERLAP', 'GROWTH_STAGE_ENDED', 'GROWTH_PAST_WEEK_CHANGED', 'GROWTH_GOAL_INVALID', 'GROWTH_GOAL_BELOW_PAST',
  'GROWTH_SLOT_TAKEN', 'GROWTH_WORK_PLANNED', 'GROWTH_WORK_DELETED', 'GROWTH_PLATFORM_MISMATCH', 'GROWTH_NOT_PUBLISHED',
  'GROWTH_POST_TAKEN', 'GROWTH_POST_DELETED', 'GROWTH_REASON_REQUIRED', 'GROWTH_TARGET_TAKEN', 'GROWTH_TRY_CLOSED', 'GROWTH_NO_DATA',
  'GROWTH_LESSON_DIFFERS', 'GROWTH_LESSON_TESTED', 'GROWTH_RESULT_COUNTED', 'GROWTH_TARGET_PUBLISHED', 'GROWTH_TEXT_NAMES_WORK',
  'GROWTH_SCRIPT_REQUIRED', 'GROWTH_MEDIA_REQUIRED',
  'GROWTH_ALREADY_UNDONE', 'GROWTH_UNAVAILABLE',
] as const;
export type GrowthError = (typeof GROWTH_ERRORS)[number];

const at = z.string().datetime({ offset: true });
const publication = z.object({
  id, revision, workItemId: id, platform, connectionId: id.nullable(), jobId: id.nullable(), source: z.enum(['job', 'manual']),
  /** A pretend publish of a test site (its provider id starts with `sim_`): always labelled, never presented as sent. */
  simulated: z.boolean(), contentVersionId: id.nullable(), state: z.enum(PUBLICATION_STATES),
  simulationScheduled: z.literal(true).optional(),
  publishedAt: at.nullable(), url: z.string().nullable(), postId: id.nullable(),
}).strict();
export type GrowthPublication = z.infer<typeof publication>;

export const growthSummaryInput = z.object({
  businessId: id,
  /** First day of `days`; by default the stage start or the first of this month, whichever is earlier. */
  from: day.nullable().default(null),
}).strict();
/** Older publications than the summary carries, newest first; `cursor` is the last id of the previous page. */
export const publicationsPageInput = z.object({ businessId: id, cursor: id.nullable(), limit: z.number().int().min(1).max(100) }).strict();
export const publicationsPage = z.object({ rows: z.array(publication), nextCursor: id.nullable() }).strict();

/** One read for the account pages and for the coach: both see the same facts at the same moment. */
export const workSource = z.strictObject({
  title: z.string(), action: z.enum(['copy', 'angle', 'split']), workItemId: id,
});

export const growthSummary = z.object({
  calendarReady: z.boolean().optional(),
  legacyWorks: z.array(id).optional(),
  independentWorks: z.array(z.strictObject({
    workItemId: id, title: z.string(), platforms: z.array(platform), createdOn: day, source: workSource.nullable(),
  })).optional(),
  contractVersion: z.literal(SUMMARY_VERSION), businessId: id, asOf: at,
  intakeClosed: z.boolean().optional(), positionAvailable: z.boolean().optional(),
  primaryPlatform: z.string().nullish(), bindings: z.record(z.string(), id).optional(),
  /** Today in the stage time zone (UTC without a stage). */
  today: day,
  stage: z.object({ id, number: z.number().int(), startsOn: day, timeZone: z.string(), revision, planRevision: revision }).strict().nullable(),
  engagement: z.array(z.object({
    platform, rates: z.array(z.number().nonnegative()).length(3).nullable(),
    likes: z.number().nonnegative().nullable(), comments: z.number().nonnegative().nullable(), shares: z.number().nonnegative().nullable(),
  }).strict()).optional(),
  goals: z.array(z.object({ id, platform, version: z.number().int().min(1), weeks: z.array(z.number().int()).length(4),
    source: z.enum(GOAL_SOURCES), positioningVersionId: id.nullable(), bindingId: id.optional(), confirmedAt: at }).strict()),
  slots: z.array(z.object({ id, revision, legacy: z.literal(true).optional(), platforms: z.array(platform), plannedOn: day, direction: z.string().nullable(),
    title: z.string().nullable(), state: z.enum(['open', 'taken', 'skipped', 'removed']), workItemId: id.nullable() }).strict()),
  /** Own posts by the day they went out (stage time zone), each with its latest cumulative number. `unread` posts have no number.
   *  Posts of deleted works are left out for good. */
  days: z.array(z.object({ platform, metric: z.enum(GROWTH_METRICS), on: day, posts: z.number().int(), unread: z.number().int(),
    value: z.number().nullable() }).strict()),
  daysFrom: day,
  /** Own posts whose publishing day is unknown: in no week, so the platform's numbers cannot be called complete. */
  undated: z.array(z.object({ platform, posts: z.number().int().min(1) }).strict()),
  /** Went out (or perhaps did: `on` is null) but its numbers have not been found, counted over all publications. Pretend ones are left out. */
  waiting: z.array(z.object({ platform, on: day.nullable(), publications: z.number().int().min(1) }).strict()),
  /** `readThrough`: the last day that was over when the account was read to its end; null while never read or still reading older posts. */
  connections: z.array(z.object({ id, platform, status: z.string(), lastSuccessAt: at.nullable(), readThrough: day.nullable() }).strict()),
  /** The newest 200; the rest through growth.publications. */
  publications: z.array(publication),
  tries: z.array(z.object({ id, revision, platform, variable: z.enum(TRY_VARIABLES), change: z.string(), metric: z.string(),
    state: z.enum(['accepted', 'rejected', 'withdrawn', 'settled']), sourceDeleted: z.boolean(), publicationId: id.nullable(),
    targetSlotId: id.nullable(), targetWorkItemId: id.nullable(), lessonId: id.nullable(),
    outcome: z.enum(TRY_OUTCOMES).nullable(), decidedAt: at }).strict()),
  lessons: z.array(z.object({ id, revision, platform: platform.nullable(), statement: z.string(), origin: z.enum(['review', 'user']),
    choice: z.enum(['auto', 'on', 'off']), better: z.number().int(), same: z.number().int(), worse: z.number().int(),
    sourceDeleted: z.boolean() }).strict()),
}).strict();
export type GrowthSummary = z.infer<typeof growthSummary> & { dayActorId?: string; planActorId?: string };

/**
 * Watching the finished video for a review: interface only, no code reads or charges it yet. The amount is confirmed by the user once
 * per attempt; reopening the same report returns the same attempt and never charges again. `watched` needs a real provider answer.
 */
export type VideoWatchAttempt = {
  id: string; publicationId: string; requestId: string; assetId: string | null; quotedCredits: number; confirmedAt: string;
  state: 'no_video' | 'watching' | 'watched' | 'failed'; watchedSeconds: number | null; chargedCredits: number; failureCode: string | null;
};
