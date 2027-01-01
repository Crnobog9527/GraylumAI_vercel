/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { reviewDecideInput, TRY_VARIABLES } from '../../shared/growth/contract';
import { GROWTH_PLATFORMS, PLATFORM_METRIC } from '../../shared/growth/platforms';
import { createHash } from 'node:crypto';
import { reviewAdvice, type Advice, type Fact } from '../../shared/growth/reviewAdvice';
import { diagnosticSchema } from '../publishMonitor/coach/rows';
import { loadCoachHandbooks } from '../publishMonitor/coach/handbooks';
import { diagnosePost, RATE_KEYS, type Handbook, withDerived } from '../publishMonitor/coach/funnel';
import { engagement, median } from '../publishMonitor/coach/stats';
import { GrowthRefused, reviewWrite, writeGrowth } from './store';

export const reviewResultsInput = z.object({
  businessId: z.uuid(), advice: z.boolean().optional(), publicationIds: z.array(z.uuid()).min(1).max(200),
}).strict();
const count = z.number().nonnegative();
const row = z.object({
  id: z.uuid(), revision: z.int().nonnegative(), platform: z.enum(GROWTH_PLATFORMS),
  metrics: z.record(z.string(), count), manual: z.boolean(),
  day7: count.nullable(), samples: z.int().nonnegative(), place: z.int().positive().nullable(),
  attempt: z.object({ variable: z.enum(TRY_VARIABLES), metric: z.string(), adopted: z.int().positive() }).strict().nullable(),
}).strict();

export function reviewResult({ metrics, ...record }: z.infer<typeof row>) {
  const { likes, comments, shares, saves } = metrics;
  const reach = metrics[PLATFORM_METRIC[record.platform]] ?? null;
  const interactions = likes === undefined || comments === undefined || shares === undefined
    ? null : likes + comments + shares + (saves ?? 0);
  const rate = engagement(metrics, PLATFORM_METRIC[record.platform])?.rate ?? null;
  // A question at the end is an experiment when nobody commented, never a diagnosis of retention.
  const { rates } = withDerived({ rates: metrics, videoSeconds: null });
  const noReplies = record.platform === 'x' ? reach !== null && reach > 0 && comments === 0
    : rates.comment_rate === 0 && comments === 0;
  const suggestion = noReplies ? 'ending' : record.platform === 'youtube' ? 'title' : 'opening';
  return {
    ...record, reach, interactions, rate, includesSaves: saves !== undefined,
    shares: shares ?? null, comments: comments ?? null, suggestion,
  } as const;
}
type Db = Pick<SupabaseClient, 'rpc'>;
const snapshot = z.string().regex(/^[a-f0-9]{64}$/);
const savedItem = z.object({
  key: z.string(), variable: z.enum(['opening','title','cover','ending','length','format','direction']),
  change: z.string(), metric: z.string(), confidence: z.enum(['data','early','guess']), reason: z.string(),
  rule: z.enum(['1','2','3a','3b','4','5','6','7']), hint: z.boolean().optional(),
  facts: z.array(z.object({ name: z.string(), value: count, median: count.nullable(), count: z.int().nonnegative(),
    source: z.enum(['computed','platform','user','screenshot','handbook']) })).max(20),
});
const detail = row.extend({
  saved: z.object({ tryId: z.uuid(), item: savedItem }).nullish(),
  snapshot, mature: z.boolean(), direction: z.string().nullable(),
  dayFacts: z.array(z.object({ name: z.string(), value: count, median: count.nullable(), count: z.int().nonnegative(),
    source: z.enum(['user', 'computed']) }).strict()).max(5),
  shot: diagnosticSchema.nullable(), history: z.array(diagnosticSchema).max(10), tried: z.array(z.string()),
  next: z.object({ id: z.uuid(), direction: z.string().nullable(), phase: z.enum(['direction', 'opening', 'length']) }).strict().nullable(),
  current: z.object({ variable: z.enum(TRY_VARIABLES), change: reviewDecideInput.shape.change, metric: reviewDecideInput.shape.metric,
    lessonId: z.uuid(), results: z.int().nonnegative() }).strict().nullable(),
}).strict();
type Detail = z.infer<typeof detail>;
export const reviewCommand = z.union([reviewDecideInput, z.object({
  businessId: z.uuid(), requestId: z.uuid(), publicationId: z.uuid(), expectedPublicationRevision: z.int().positive(),
  adviceKey: z.string().min(1).max(40), digest: snapshot, decision: z.enum(['accepted', 'rejected']),
  target: z.object({ kind: z.literal('slot'), id: z.uuid(), expectedRevision: z.int().positive(),
    contentVersionId: z.null(), copyVersionId: z.null() }).strict().nullable(),
}).strict().refine(x => (x.decision === 'accepted') === !!x.target)]);
type Command = z.infer<typeof reviewCommand>;
export type ReviewResult = ReturnType<typeof reviewResult> & {
  advice?: Advice[]; digest?: string; directionSlot?: string; saved?: { tryId: string; item: Advice };
};

function screenshotFacts(record: Detail, handbook: Handbook | null): Fact[] {
  const { shot, history } = record;
  if (!shot) return [];
  const diagnosis = diagnosePost(shot, handbook, history);
  if (handbook) {
    return diagnosis.layer_results.flatMap(layer => {
      if (layer.status !== 'fail') return [];
      return Object.entries(layer.value).flatMap(([name, value]) => {
        const line = layer.line?.[name];
        const threshold = line?.min !== undefined && value < line.min ? line.min : line?.max !== undefined && value > line.max ? line.max : null;
        return threshold === null ? [] : [{ name, value, median: threshold, count: 0, source: 'handbook' as const }];
      });
    });
  }
  const prior = history.map(d => withDerived(d).rates);
  return RATE_KEYS.flatMap(name => {
    const value = diagnosis.rates[name];
    const values = prior.flatMap(r => r[name] === undefined ? [] : [r[name]]);
    return value === undefined ? [] : [{ name, value, median: median(values), count: values.length, source: 'screenshot' as const }];
  });
}

function candidates(record: Detail, handbooks: Map<string, Handbook>) {
  const { snapshot, dayFacts, mature, next, direction, current, tried, shot, history, saved, ...legacy } = record;
  const result = reviewResult(legacy);
  const book = handbooks.get(record.platform);
  const handbook = book?.calibration === 'owner_confirmed' ? book : null;
  const latest: Fact[] = result.reach === null ? [] : [{ name: PLATFORM_METRIC[record.platform], value: result.reach,
    median: null, count: 0, source: result.manual ? 'user' : 'platform' }];
  const advice = reviewAdvice({ platform: record.platform, mature, next, direction, hasShot: !!shot, current, tried, day7: dayFacts, latest,
    screenshots: screenshotFacts(record, handbook), handbook: !!handbook, screenshotCount: history.length });
  const digest = createHash('sha256').update(JSON.stringify([snapshot, direction, advice])).digest('hex');
  return { result: { ...result, advice, digest, ...(saved ? { saved } : {}),
    ...(next?.phase === 'direction' ? { directionSlot: next.id } : {}) }, snapshot, current, latest };
}

async function readCandidates(db: Db, actor: string, input: z.infer<typeof reviewResultsInput>) {
  const { data, error } = await db.rpc('growth_review_results', {
    a: actor, b: input.businessId, p_ids: input.publicationIds, p_advice: true,
  });
  const parsed = !error && z.array(detail).max(200).safeParse(data);
  if (!parsed || !parsed.success) throw new GrowthRefused('GROWTH_UNAVAILABLE');
  const books = parsed.data.some(r => r.platform === 'tiktok') ? await loadCoachHandbooks(db, process.env) : new Map<string, Handbook>();
  return parsed.data.map(r => candidates(r, books));
}

export async function readReviewResults(db: Db, actor: string, input: z.infer<typeof reviewResultsInput>, enabled = false): Promise<ReviewResult[]> {
  if (enabled && input.advice) return (await readCandidates(db, actor, input)).map(r => r.result);
  const { data, error } = await db.rpc('growth_review_results', { a: actor, b: input.businessId, p_ids: input.publicationIds });
  const parsed = !error && z.array(row).max(200).safeParse(data);
  if (!parsed || !parsed.success) throw new GrowthRefused('GROWTH_UNAVAILABLE');
  return parsed.data.map(reviewResult);
}

export async function decideReview(db: Db, actor: string, input: Command, enabled: boolean) {
  if (!enabled) {
    if ('adviceKey' in input) throw new GrowthRefused('GROWTH_OFF');
    return writeGrowth(db, actor, 'growth_decide_review', input);
  }
  const receipt = () => reviewWrite(db, actor, input, null);
  const previous = await receipt();
  if (previous) return previous;
  const { businessId, publicationId } = input;
  const [view] = await readCandidates(db, actor, { businessId, publicationIds: [publicationId] });
  const fresh = 'adviceKey' in input;
  const selected = fresh ? view?.result.advice.find(c => c.key === input.adviceKey && c.variable)
    : view?.result.advice.find(c => c.variable === input.variable && c.change === input.change);
  if (fresh && (!selected || !view || view.result.digest !== input.digest || view.result.revision !== input.expectedPublicationRevision)) {
    const saved = await receipt();
    if (saved) return saved;
    throw new GrowthRefused('GROWTH_VERSION_CONFLICT');
  }
  // A legacy simulation is absent from the live read. The locked publication decides whether rehearsal is allowed.
  const facts = selected?.facts ?? view?.latest ?? [];
  const server = {
    snapshot: view?.snapshot, variable: fresh ? selected!.variable : input.variable, change: fresh ? selected!.change : input.change,
    metric: fresh ? selected!.metric : input.metric,
    lessonId: !input.target ? null : selected?.key === 'continue' ? view?.current?.lessonId : fresh ? null : input.lessonId,
    // stage_history_detail projects facts verbatim into the strict legacy history and transition schemas.
    basis: { watchedVideo: false, asOf: new Date().toISOString(), comparedPosts: Math.max(0, ...facts.map(f => f.count)),
      facts: facts.map(({ name, value, source }) => ({ name, value, source: source === 'handbook' ? 'screenshot' : source })),
      ...(selected ? { advice: selected } : {}),
      confidence: selected?.confidence ?? 'guess', key: selected?.key ?? 'legacy' },
  };
  try {
    const saved = await reviewWrite(db, actor, input, server);
    if (!saved) throw new GrowthRefused('GROWTH_UNAVAILABLE');
    return saved;
  } catch (e) {
    if (e instanceof GrowthRefused && e.code === 'GROWTH_VERSION_CONFLICT') {
      const saved = await receipt();
      if (saved) return saved;
    }
    throw e;
  }
}
