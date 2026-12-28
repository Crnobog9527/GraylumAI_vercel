/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { TRY_VARIABLES } from '../../shared/growth/contract';
import { GROWTH_PLATFORMS, PLATFORM_METRIC } from '../../shared/growth/platforms';
import { withDerived } from '../publishMonitor/coach/funnel';
import { engagement } from '../publishMonitor/coach/stats';
import { GrowthRefused } from './store';

export const reviewResultsInput = z.object({
  businessId: z.uuid(), publicationIds: z.array(z.uuid()).min(1).max(200),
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
export type ReviewResult = ReturnType<typeof reviewResult>;

export async function readReviewResults(db: Pick<SupabaseClient, 'rpc'>, actor: string, input: z.infer<typeof reviewResultsInput>) {
  const { data, error } = await db.rpc('growth_review_results', {
    a: actor, b: input.businessId, p_ids: input.publicationIds,
  });
  const parsed = !error && z.array(row).max(200).safeParse(data);
  if (!parsed || !parsed.success) throw new GrowthRefused('GROWTH_UNAVAILABLE');
  return parsed.data.map(reviewResult);
}
