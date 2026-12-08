/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { reasoningPolicy } from '../turn/admission/reasoningPolicy';

/*
 * MODEL-ADMIT run state. No new table: one server-managed system_settings row (the administrator's settings editor refuses
 * it, adminSettings.ts) holding the one active run and the last result per model, and one administrator setting with the
 * switch and the per-run spend cap. Every write is a compare-and-swap of the whole value (the bill2PlatformAlerts pattern), so
 * two writers never both win: one active run at a time, one ticker per lease.
 */
export const ADMISSION_CONFIG_KEY = 'model_admission';
export const ADMISSION_RUNS_KEY = 'model_admission_runs';
const usd = z.string().regex(/^(0|[1-9][0-9]{0,6})(\.[0-9]{1,12})?$/);

/** Off unless the controller set a spend cap for staging (Owner budget); production needs its own approval (AGENTS §1). */
export const admissionConfig = z.object({ enabled: z.boolean(), maxRunUsd: usd }).strict();
export type AdmissionConfig = z.infer<typeof admissionConfig>;

const limits = z.object({ providerSlug: z.string(), contextTokens: z.number().int().positive(), promptUsdPerMillion: z.string(),
  completionUsdPerMillion: z.string(), requestUsd: z.string(), cacheWriteUsdPerMillion: z.string().optional() }).passthrough();
const result = z.discriminatedUnion('state', [
  /** Written before the request leaves; a run that finds one on its next tick cannot know the outcome and stops. */
  z.object({ state: z.literal('sent'), at: z.string() }).strict(),
  z.object({ state: z.literal('passed'), costUsd: usd, providerId: z.string(), rB: z.number(), rT: z.number() }).strict(),
  z.object({ state: z.literal('failed'), costUsd: usd.nullable(), reason: z.string(), providerId: z.string().optional() }).strict(),
]);
export type SampleResult = z.infer<typeof result>;
export const activeRun = z.object({
  id: z.string().uuid(), modelId: z.string().uuid(), model: z.string(), endpointTag: z.string(), providerName: z.string(),
  limits, pricingHash: z.string(), outputLimit: z.number().int().positive(),
  reasoning: z.array(reasoningPolicy).min(1), matrixReasoning: reasoningPolicy,
  manifestHash: z.string(), samples: z.number().int().positive(), upperUsd: usd, capUsd: usd,
  startedAt: z.string(), startedBy: z.string(), cancelling: z.boolean(),
  lease: z.object({ id: z.string().uuid(), until: z.string() }).strict().nullable(),
  results: z.record(z.string(), result),
}).strict();
export type ActiveRun = z.infer<typeof activeRun>;
export const runSummary = z.object({
  runId: z.string().uuid(), model: z.string(), endpointTag: z.string(),
  status: z.enum(['passed', 'failed', 'cancelled']), reason: z.string().optional(),
  purposes: z.array(z.string()).optional(), spentUsd: usd, unknownCostSamples: z.number().int().nonnegative(),
  passed: z.number().int().nonnegative(), samples: z.number().int().nonnegative(), finishedAt: z.string(),
}).strict();
export type RunSummary = z.infer<typeof runSummary>;
export const runsState = z.object({
  version: z.literal(1), active: activeRun.nullable(), last: z.record(z.string(), runSummary),
}).strict();
export type RunsState = z.infer<typeof runsState>;
const EMPTY: RunsState = { version: 1, active: null, last: {} };

export class AdmissionStateError extends Error {}

async function readRow(db: SupabaseClient, key: string) {
  const row = await db.from('system_settings').select('value').eq('key', key).maybeSingle();
  if (row.error) throw new AdmissionStateError('MODEL_ADMISSION_STATE_UNAVAILABLE');
  return row.data as { value: unknown } | null;
}

export async function readAdmissionConfig(db: SupabaseClient): Promise<AdmissionConfig | null> {
  const row = await readRow(db, ADMISSION_CONFIG_KEY);
  const parsed = admissionConfig.safeParse(row?.value);
  return parsed.success ? parsed.data : null;
}

export async function readRuns(db: SupabaseClient): Promise<{ state: RunsState; stored: unknown }> {
  const row = await readRow(db, ADMISSION_RUNS_KEY);
  if (!row) return { state: EMPTY, stored: undefined };
  const parsed = runsState.safeParse(row.value);
  // A damaged row is never overwritten silently: the run state is the record of what was spent.
  if (!parsed.success) throw new AdmissionStateError('MODEL_ADMISSION_STATE_INVALID');
  return { state: parsed.data, stored: row.value };
}

/** Applies `change` to the current state and stores it only if nobody wrote in between; `change` returning null writes nothing.
 * Returns the stored state, or null when `change` declined. */
export async function updateRuns(db: SupabaseClient, change: (state: RunsState) => RunsState | null): Promise<RunsState | null> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const { state, stored } = await readRuns(db);
    const next = change(structuredClone(state));
    if (!next) return null;
    const value = runsState.parse(next);
    if (stored === undefined) {
      const inserted = await db.from('system_settings').insert({ key: ADMISSION_RUNS_KEY, value }).select('key');
      if (inserted.error?.code === '23505') continue;
      if (inserted.error) throw new AdmissionStateError('MODEL_ADMISSION_STATE_UNAVAILABLE');
      if (inserted.data?.length) return value;
    } else {
      const saved = await db.from('system_settings').update({ value })
        .eq('key', ADMISSION_RUNS_KEY).eq('value', JSON.stringify(stored)).select('key');
      if (saved.error) throw new AdmissionStateError('MODEL_ADMISSION_STATE_UNAVAILABLE');
      if (saved.data?.length) return value;
    }
  }
  throw new AdmissionStateError('MODEL_ADMISSION_STATE_BUSY');
}
