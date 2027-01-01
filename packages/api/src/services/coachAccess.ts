/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { runtimeLocalEndpoint } from './turn/settings/stagingEnvironment';
import { readSettingRow } from './turn/settings/pageSettings';
import { readTurnRouteEnv } from '../lib/envValidator';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { firstLoopHost, simulationAllowed, simulationModule, simulationRegistration } from './firstLoopAccess';
import { workbenchService } from './artifacts/workbench';
import { listBusinesses } from './opc/businessArchive';
import { isPositioningWorkflow } from './opc/positioningWorkflow';
import { opcService } from './opc/service';
import { mentorSkillAvailable } from './turn/mentorSkill';
import { FIXED_QUESTIONS } from './turn/fixedQuestions';
import type { MentorContext } from './turn/mentorContext';
import { isOpeningInput, openingRequestId } from '../shared/opcQuestions';

const fields = ['goal', 'track', 'audience', 'platforms', 'benchmarks', 'resources', 'assets'];
const uuid = z.string().uuid();
export const coachScope = z.object({ draftId: uuid, businessId: uuid, projectId: uuid, roundId: uuid,
  version: z.int().nonnegative() }).strict();
type Scope = z.infer<typeof coachScope>;
// Derived from the verified registration only. Neither flag is a request field.
// Only the server can bind a paused reply to this checklist and its prerequisites.
export const coachRevision = z.object({ reviewVersion: z.int().nonnegative(), upstream: z.record(z.string(), z.int().nonnegative()) });
type Revision = z.infer<typeof coachRevision>;
export function sameRevision(saved: Revision | undefined, current: Revision | undefined) {
  if (!saved) return true;
  return !!current && saved.reviewVersion === current.reviewVersion &&
    Object.keys(saved.upstream).length === Object.keys(current.upstream).length &&
    Object.entries(saved.upstream).every(([id, version]) => current.upstream[id] === version);
}
export type AdmittedCoach = Scope & { revision?: Revision; phase?: 'diagnosis' | 'strategy'; upstream?: string[] };
const config = z.object({ actor: uuid, moduleId: uuid, enabled: z.boolean() }).strict();

// Only in the disposable stack. Keep the actor reservation when enabled=false:
// removing the client scope cannot switch this account to legacy mentor or resume.
export async function reservedCoach(admin: SupabaseClient, actor: string) {
  if (firstLoopHost() !== 'local') return null;
  const { data, error } = await readSettingRow(admin, 'workspace_coach_local');
  if (error) throw new Error('COACH_CONFIG_UNAVAILABLE');
  if (!data) return null;
  const pilot = config.parse(data.value);
  return pilot.actor === actor ? pilot : null;
}

export function coachEnabled() {
  if (firstLoopHost() !== 'local') return false;
  const { url, databaseHost } = readTurnRouteEnv();
  return !!url && new URL(url).host === databaseHost && runtimeLocalEndpoint() === url;
}

const workflow = z.object({ id: z.string(), steps: z.array(z.object({
  id: z.string().min(1), dependsOn: z.array(z.string()), information: z.array(z.object({ id: z.string() })),
})) });
export function coachSteps(raw: unknown) {
  const parsed = workflow.safeParse(raw);
  if (!parsed.success || parsed.data.id === simulationRegistration || !isPositioningWorkflow(raw)) return null;
  const { steps } = parsed.data;
  const first = steps.find(step => !step.dependsOn.length);
  if (!first || first.information.length !== fields.length
    || !fields.every(id => first.information.some(field => field.id === id))) return null;
  // Keep the one-step local interview fixture. Never guess from a title or array position.
  if (steps.length === 1) return [first.id];
  const diagnosis = steps.find(s => s.information.some(f => f.id === 'benchmark_findings'));
  const strategy = steps.find(s => s.information.some(f => f.id === 'positioning'));
  if (steps.length !== 3 || !diagnosis || !strategy || new Set([first.id, diagnosis.id, strategy.id]).size !== 3
    || diagnosis.dependsOn.length !== 1 || diagnosis.dependsOn[0] !== first.id
    || strategy.dependsOn.length !== 1 || strategy.dependsOn[0] !== diagnosis.id
    || !(raw as { reportGeneration?: unknown }).reportGeneration) return null;
  return [first.id, diagnosis.id, strategy.id];
}

export function interviewStep(raw: unknown) {
  return coachSteps(raw)?.[0] ?? null;
}

export async function coachAccess(admin: SupabaseClient, user: SupabaseClient, actor: string,
  target?: { draftId: string; businessId: string }) {
  const pilot = await reservedCoach(admin, actor);
  if (!pilot?.enabled || !coachEnabled() || pilot.moduleId === simulationModule || !await simulationAllowed(admin, actor)) return null;
  const { moduleId } = pilot;
  const steps = new Map<string, string[]>();
  const minimum = new Map<string, number>();
  const rows = await workbenchService(user, admin, actor).catalog(moduleId, raw => {
    if (Array.isArray(raw)) for (const row of raw) {
      const id = coachSteps(row.workflow);
      if (id) {
        steps.set(row.id, id);
        minimum.set(row.id, Math.max(3, row.workflow.reportGeneration?.minQualifiedBenchmarks ?? 3));
      }
    }
  });
  const eligible = rows.filter(row => row.moduleId === moduleId && row.id !== simulationRegistration && steps.has(row.id));
  if (eligible.length !== 1) return null;
  const row = eligible[0]!;
  const stepIds = steps.get(row.id)!;
  if (!await mentorSkillAvailable(admin, row)) return null;
  const active = (await listBusinesses(admin, actor)).filter(b => !b.isArchived);
  const entry = { actor, moduleId, registration: row.id, minimum: minimum.get(row.id)!, stepIds, stepId: stepIds[0]! };
  // The pilot starts in a blank profile, never imports a business or rewrites a manual draft.
  if (!target) return active.length ? null : { ...entry, bound: null };
  const business = active.find(b => b.businessId === target.businessId && !b.currentSourceVersionId);
  const binding = business?.drafts.find(d => d.draftId === target.draftId);
  if (!binding || active.length !== 1 || business?.drafts.length !== 1) return null;
  const draft = await opcService(user, admin, undefined, actor).read(binding.draftId);
  const snap = draft.snapshot;
  if (draft.mode !== 'mentor' || draft.accountRevision || draft.conversationDeleted || draft.moduleId !== moduleId
    || (draft.positionBusinessId != null && draft.positionBusinessId !== target.businessId) || draft.draftId !== binding.draftId
    || draft.projectId !== binding.projectId
    || draft.sessionId !== binding.sessionId || draft.roundId !== binding.roundId || snap?.state !== 'draft'
    || snap.roundId !== binding.roundId || snap.projectId !== binding.projectId || snap.revisionId !== row.revisionId
    || snap.packageHash !== row.packageHash || snap.skillId !== row.skillId || snap.workflow?.id !== row.workflow.id
    || stepIds.some(id => !snap.steps?.[id] || !draft.information?.[id] || !draft.stepConfirmation?.[id]
      || draft.stepConfirmation[id].stepConfirmed !== snap.steps[id].valid)) return null;
  if (stepIds.length === 3 && (!snap.workflow.reportGeneration || snap.workflow.steps.length !== 3
    || stepIds.some((id, i) => {
      const step = snap.workflow.steps.find((s: { id: string }) => s.id === id);
      return !step || step.dependsOn.length !== (i ? 1 : 0) || (i && step.dependsOn[0] !== stepIds[i - 1]);
    }))) return null;
  const stepId = stepIds.find(id => !snap.steps[id].valid) ?? stepIds[stepIds.length - 1]!;
  const version: number = snap.steps[stepId].version;
  const schema = draft.information[stepId].schema;
  const openQuestions = FIXED_QUESTIONS.filter(q => schema.some((f: { id: string }) => f.id === q.fieldId) && q.id !== 'benchmarks'
    && !draft.information[stepId]?.values?.[q.fieldId]?.value).flatMap(q => Object.values(q.question));
  const revision = coachRevision.parse({reviewVersion: snap.steps[stepId].reviewVersion ?? 0,
    upstream: Object.fromEntries(stepIds.slice(0, stepIds.indexOf(stepId)).map(id => [id, snap.steps[id].version]))});
  return { ...entry, stepId, revision, bound: { ...binding, openQuestions,
    businessId: target.businessId, version, confirmed: snap.steps[stepId].valid === true } };
}

export async function admitCoach(admin: SupabaseClient, user: SupabaseClient, actor: string,
  input: { coach?: Scope; moduleId: string; sessionId: string; stepId: string; requestId: string; text: string }): Promise<AdmittedCoach | null> {
  const scope = input.coach;
  if (!scope || (input.text.startsWith('HOST_') && !isOpeningInput(input.text))) return null;
  const access = await coachAccess(admin, user, actor, scope);
  const b = access?.bound;
  if (!b || b.confirmed || input.moduleId !== access.moduleId || input.stepId !== access.stepId
    || input.sessionId !== b.sessionId || b.projectId !== scope.projectId || b.roundId !== scope.roundId
    || b.version !== scope.version) return null;
  if (isOpeningInput(input.text) && input.requestId !== openingRequestId(b.draftId, b.roundId, access.stepId, 'coach')) return null;
  const index = access.stepIds.indexOf(input.stepId);
  return { ...scope, revision: access.revision, ...(index > 0 ? {
    phase: index === 1 ? 'diagnosis' as const : 'strategy' as const, upstream: access.stepIds.slice(0, index) } : {}) };
}

export async function admitCoachReport(admin: SupabaseClient, user: SupabaseClient, actor: string,
  input: { coach?: Scope; moduleId: string; sessionId: string; projectId: string; roundId: string }) {
  const scope = input.coach;
  if (!scope || input.projectId !== scope.projectId || input.roundId !== scope.roundId) return false;
  const access = await coachAccess(admin, user, actor, scope);
  const b = access?.bound;
  return !!b && b.confirmed && access.stepIds.length === 3 && access.stepId === access.stepIds[2]
    && input.moduleId === access.moduleId && input.sessionId === b.sessionId && b.projectId === input.projectId
    && b.roundId === input.roundId && b.version === scope.version;
}

export function currentCoach(ctx: MentorContext, stepId: string, scope: AdmittedCoach) {
  const step = ctx.work.steps[stepId];
  return ctx.mode === 'mentor' && ctx.draftId === scope.draftId && ctx.roundId === scope.roundId
    && ctx.projectId === scope.projectId && step?.version === scope.version && !step.valid
    && (!scope.revision || ((step.reviewVersion ?? 0) === scope.revision.reviewVersion &&
      Object.entries(scope.revision.upstream).every(([id, version]) => ctx.work.steps[id]?.version === version)))
    && (!scope.upstream || scope.upstream.every(id => ctx.work.steps[id]?.valid));
}
