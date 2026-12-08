/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createHash, randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { logger } from '../../lib/logger';
import { decimal } from '../turn/provider/decimal';
import { createRuntimeBudget, type RuntimeBudget } from '../turn/settings/budget';
import { readOpenRouterKeyOrUnset } from '../models/openRouterKey';
import type { PricingDeps } from '../turn/admission/pricingAdmission';
import { money, requestBody, type PlannedSample } from './plan';
import { cacheObserved, judgeSample } from './evaluate';
import { sendSample } from './send';
import { loadAdmissionRoute, type AdmissionRoute } from './route';
import { readAdmissionConfig, readRuns, readSetting, updateRuns, type ActiveRun, type RunSummary, type RunsState } from './state';
import { writeAdmittedProfile } from './profileWrite';
import { freezeCheck } from './freeze';
import { RUNTIME_PAYG_SETTING } from '../turn/settingKeys';

/*
 * MODEL-ADMIT runner. An administrator starts a run (after seeing its highest possible cost); the every-minute cron advances it
 * inside one function invocation at a time (a lease), sending samples while enough time is left for the slowest one. Each
 * sample is recorded as sent before it leaves and with its receipt after; a run that finds a sent sample without a receipt never
 * resends it and stops. The spend cap counts every known cost and every unknown one at its upper bound. The profile is written
 * only when every planned sample passed.
 */
/** Longer than one 300 s invocation, so a lease is never taken over while its holder can still write. */
export const LEASE_MS = 330_000;
/** A sample is started only with this much work time left (most finish far sooner; a slower one ends the run as unknown). */
export const SAMPLE_START_MS = 150_000;

export type Deps = { pricing?: PricingDeps; transport?: typeof fetch; now?: () => number; budget?: RuntimeBudget };
const nowIso = (deps: Deps) => new Date((deps.now ?? Date.now)()).toISOString();
const sameRoute = (run: ActiveRun, route: AdmissionRoute) => run.manifestHash === route.plan.manifestHash
  && run.pricingHash === route.pricingHash && run.endpointTag === route.endpointTag && run.outputLimit === route.outputLimit;

export async function estimateAdmission(admin: SupabaseClient, modelId: string, deps: Deps = {}) {
  const [config, loaded] = await Promise.all([readAdmissionConfig(admin), loadAdmissionRoute(admin, modelId, deps.pricing)]);
  if (!loaded.ok) return { ok: false as const, reason: loaded.reason };
  if (await lendsEvidence(admin, loaded.route.model)) return { ok: false as const, reason: 'borrowed_source' as const };
  const { route } = loaded;
  // One call of this model may not freeze more than the stop-loss single-call limit: refused before anything is spent.
  const freeze = await freezeCheck(admin, route);
  if (!freeze.ok) return { ok: false as const, reason: freeze.reason!, callUpperUsd: freeze.callUpperUsd, uFastUsd: freeze.uFastUsd };
  const capUsd = config?.enabled ? money(decimal(config.maxRunUsd) < decimal(route.plan.upperUsd)
    ? decimal(config.maxRunUsd) : decimal(route.plan.upperUsd)) : null;
  return { ok: true as const, route, upperUsd: route.plan.upperUsd, capUsd, enabled: Boolean(config?.enabled),
    maxRunUsd: config?.maxRunUsd ?? null, samples: route.plan.samples.length, callUpperUsd: freeze.callUpperUsd,
    uFastUsd: freeze.uFastUsd, reason: !config?.enabled ? 'disabled' as const : decimal(route.plan.upperUsd) > decimal(config.maxRunUsd) ? 'over_cap' as const
      : undefined };
}

/** A model whose evidence another profile borrows (Opus from Sonnet) is not re-measured: replacing its evidence would leave the
 * borrower without a matching source, and the settings write would be refused after the money was spent. */
async function lendsEvidence(admin: SupabaseClient, model: string) {
  const row = await readSetting(admin, RUNTIME_PAYG_SETTING);
  // Read without the schema: a borrower must be found even in a setting that no longer validates.
  const profiles = (row?.value as { profiles?: unknown } | null)?.profiles;
  return Array.isArray(profiles) && profiles.some(p => (p as { evidenceSource?: { model?: unknown } } | null)?.evidenceSource?.model === model);
}

/** Starts a run when the administrator confirmed exactly the current highest possible cost. Starting the same model again while
 * it runs returns that run; another model's run makes this one wait. */
export async function startAdmission(admin: SupabaseClient, input: { modelId: string; confirmUsd: string; actorId: string },
  deps: Deps = {}): Promise<{ ok: true; runId: string } | { ok: false; reason: string }> {
  const estimate = await estimateAdmission(admin, input.modelId, deps);
  if (!estimate.ok) return { ok: false, reason: estimate.reason };
  if (estimate.reason) return { ok: false, reason: estimate.reason };
  if (input.confirmUsd !== estimate.upperUsd) return { ok: false, reason: 'estimate_changed' };
  if (!(await readOpenRouterKeyOrUnset(admin, { fresh: true }))) return { ok: false, reason: 'no_key' };
  const { route } = estimate, id = randomUUID();
  const stored = await updateRuns(admin, state => state.active ? null : { ...state, active: {
    id, modelId: input.modelId, model: route.model, endpointTag: route.endpointTag, providerName: route.providerName,
    limits: route.limits, pricingHash: route.pricingHash, outputLimit: route.outputLimit, reasoning: route.reasoning,
    matrixReasoning: route.matrixReasoning, manifestHash: route.plan.manifestHash, samples: route.plan.samples.length,
    upperUsd: route.plan.upperUsd, capUsd: estimate.capUsd!, startedAt: nowIso(deps), startedBy: input.actorId,
    cancelling: false, lease: null, results: {} } });
  if (stored) {
    logger.info('api', 'model_admission_started', { runId: id, modelId: input.modelId, model: route.model,
      route: route.endpointTag, upperUsd: route.plan.upperUsd, capUsd: estimate.capUsd });
    return { ok: true, runId: id };
  }
  const { state } = await readRuns(admin);
  return state.active?.modelId === input.modelId ? { ok: true, runId: state.active.id } : { ok: false, reason: 'busy' };
}

/** Asks the active run to stop. It stops before its next sample; a sample already sent still gets its receipt recorded. */
export async function cancelAdmission(admin: SupabaseClient, runId: string) {
  const stored = await updateRuns(admin, state => state.active?.id === runId && !state.active.cancelling
    ? { ...state, active: { ...state.active, cancelling: true } } : null);
  return Boolean(stored);
}

/** The ratio probe's recorded result, which the cache probe repeats. */
function cacheSource(run: ActiveRun, plan: readonly PlannedSample[]) {
  const ratio = plan.find(sample => sample.kind === 'ratio');
  const result = ratio ? run.results[ratio.id] : undefined;
  return result?.state === 'passed' ? result : undefined;
}

function spend(run: ActiveRun, plan: readonly PlannedSample[]) {
  let known = 0n, unknownUpper = 0n, unknown = 0;
  for (const sample of plan) {
    const result = run.results[sample.id];
    if (!result) continue;
    if (result.state === 'passed' || (result.state === 'failed' && result.costUsd !== null)) known += decimal(result.costUsd!);
    else if (result.state === 'sent' || result.costUsd === null) { unknownUpper += decimal(sample.upperUsd); unknown += 1; }
  }
  return { known, unknownUpper, unknown };
}

async function finish(admin: SupabaseClient, run: ActiveRun, plan: readonly PlannedSample[], status: RunSummary['status'],
  reason?: string, purposes?: string[], deps: Deps = {}) {
  await updateRuns(admin, state => {
    const current = state.active;
    if (current?.id !== run.id) return null;
    const { known, unknown } = spend(current, plan);
    const passed = Object.values(current.results).filter(r => r.state === 'passed').length;
    const summary: RunSummary = { runId: run.id, model: run.model, endpointTag: run.endpointTag, status,
      ...(reason ? { reason } : {}), ...(purposes ? { purposes } : {}), spentUsd: money(known), unknownCostSamples: unknown,
      passed, samples: run.samples, finishedAt: nowIso(deps) };
    return { ...state, active: null, last: { ...state.last, [run.modelId]: summary } } satisfies RunsState;
  });
  logger.info('api', 'model_admission_finished', { runId: run.id, model: run.model, status, reason });
  return status;
}

/** One cron step. Returns what it did, for the cron response and tests. */
export async function tickAdmission(admin: SupabaseClient, deps: Deps = {}): Promise<string> {
  const now = deps.now ?? Date.now;
  const { state } = await readRuns(admin);
  const run = state.active;
  if (!run) return 'idle';
  if (run.lease && Date.parse(run.lease.until) > now()) return 'busy';
  const leaseId = randomUUID();
  const leased = await updateRuns(admin, s => s.active?.id === run.id && (!s.active.lease || Date.parse(s.active.lease.until) <= now())
    ? { ...s, active: { ...s.active, lease: { id: leaseId, until: new Date(now() + LEASE_MS).toISOString() } } } : null);
  if (!leased?.active) return 'busy';
  return advance(admin, leased.active, leaseId, deps);
}

async function advance(admin: SupabaseClient, initial: ActiveRun, leaseId: string, deps: Deps): Promise<string> {
  let run = initial;
  const loaded = await loadAdmissionRoute(admin, run.modelId, deps.pricing);
  const plan = loaded.ok ? loaded.route.plan.samples : [];
  if (Object.values(run.results).some(r => r.state === 'sent')) return finish(admin, run, plan, 'failed', 'interrupted', undefined, deps);
  if (run.cancelling) return finish(admin, run, plan, 'cancelled', 'cancelled', undefined, deps);
  if (!loaded.ok || !sameRoute(run, loaded.route)) return finish(admin, run, plan, 'failed', 'route_changed', undefined, deps);
  const route = loaded.route;
  const key = await readOpenRouterKeyOrUnset(admin, { fresh: true });
  if (!key) return finish(admin, run, plan, 'failed', 'no_key', undefined, deps);
  const budget = deps.budget ?? createRuntimeBudget();
  const seen = new Set(Object.values(run.results).flatMap(r => 'providerId' in r && r.providerId ? [r.providerId] : []));
  for (const sample of plan) {
    if (run.results[sample.id]) continue;
    if (budget.remainingWork() < SAMPLE_START_MS) break;
    const { known, unknownUpper } = spend(run, plan);
    if (known + unknownUpper + decimal(sample.upperUsd) > decimal(run.capUsd))
      return finish(admin, run, plan, 'failed', 'budget_reached', undefined, deps);
    const body = requestBody(route, sample);
    if (createHash('sha256').update(body).digest('hex') !== sample.requestHash) return finish(admin, run, plan, 'failed', 'route_changed', undefined, deps);
    const marked = await updateRuns(admin, s => s.active?.id === run.id && s.active.lease?.id === leaseId && !s.active.cancelling
      ? { ...s, active: { ...s.active, results: { ...s.active.results, [sample.id]: { state: 'sent', at: nowIso(deps) } } } } : null);
    if (!marked?.active) {
      const { state } = await readRuns(admin);
      return state.active?.id === run.id && state.active.cancelling
        ? finish(admin, state.active, plan, 'cancelled', 'cancelled', undefined, deps) : 'lease_lost';
    }
    const outcome = await sendSample({ sample, body, route, key, budget, transport: deps.transport });
    let result: ActiveRun['results'][string];
    if (outcome.kind === 'receipt') {
      const { receipt } = outcome, cache = { cacheRead: receipt.cachedTokens, cacheWrite: receipt.cacheWriteTokens };
      let verdict: { ok: true; rB: number; rT: number } | { ok: false; reason: string } = seen.has(outcome.providerId)
        ? { ok: false, reason: 'receipt_conflict' } : judgeSample(sample, receipt, route.providerName);
      // The cache probe repeats the ratio probe; one of the two must show the provider's prompt cache at work.
      if (verdict.ok && sample.kind === 'cache' && !cacheObserved(cacheSource(run, plan), cache))
        verdict = { ok: false, reason: 'cache_not_observed' };
      seen.add(outcome.providerId);
      result = verdict.ok ? { state: 'passed', costUsd: receipt.costUsd, providerId: outcome.providerId, rB: verdict.rB,
        rT: verdict.rT, ...cache } : { state: 'failed', costUsd: receipt.costUsd, reason: verdict.reason, providerId: outcome.providerId };
    } else result = outcome.kind === 'not_sent' ? { state: 'failed', costUsd: '0', reason: 'not_sent' }
      : { state: 'failed', costUsd: outcome.costUsd, reason: outcome.reason };
    // The receipt is recorded even when the run was cancelled meanwhile; only this lease's holder writes results.
    const recorded = await updateRuns(admin, s => s.active?.id === run.id && s.active.lease?.id === leaseId
      ? { ...s, active: { ...s.active, results: { ...s.active.results, [sample.id]: result } } } : null);
    if (!recorded?.active) {
      logger.error('api', 'model_admission_result_unrecorded', { runId: run.id, sample: sample.id, result });
      return 'lease_lost';
    }
    run = recorded.active;
    if (result.state === 'failed') return finish(admin, run, plan, 'failed', result.reason, undefined, deps);
    if (run.cancelling) return finish(admin, run, plan, 'cancelled', 'cancelled', undefined, deps);
  }
  if (plan.every(sample => run.results[sample.id]?.state === 'passed')) {
    // The stop-loss limit may have been lowered while the run went: checked again before anything is written.
    const freeze = await freezeCheck(admin, route);
    if (!freeze.ok) return finish(admin, run, plan, 'failed', freeze.reason, undefined, deps);
    const written = await writeAdmittedProfile(admin, run, route);
    return written.ok ? finish(admin, run, plan, 'passed', undefined, written.purposes, deps)
      : finish(admin, run, plan, 'failed', written.reason, undefined, deps);
  }
  // Time is up for this invocation: let the next cron minute continue at once.
  await updateRuns(admin, s => s.active?.id === run.id && s.active.lease?.id === leaseId
    ? { ...s, active: { ...s.active, lease: null } } : null);
  return 'continued';
}
