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
export function interviewStep(raw: unknown) {
  const parsed = workflow.safeParse(raw);
  if (!parsed.success || parsed.data.id === simulationRegistration || !isPositioningWorkflow(raw)) return null;
  const roots = parsed.data.steps.filter(step => !step.dependsOn.length);
  const first = roots[0];
  if (roots.length !== 1 || !first || first.information.length !== fields.length
    || !fields.every(id => first.information.some(field => field.id === id))) return null;
  return first.id;
}

export async function coachAccess(admin: SupabaseClient, user: SupabaseClient, actor: string,
  target?: { draftId: string; businessId: string }) {
  const pilot = await reservedCoach(admin, actor);
  if (!pilot?.enabled || !coachEnabled() || pilot.moduleId === simulationModule || !await simulationAllowed(admin, actor)) return null;
  const { moduleId } = pilot;
  const steps = new Map<string, string>();
  const rows = await workbenchService(user, admin, actor).catalog(moduleId, raw => {
    if (Array.isArray(raw)) for (const row of raw) {
      const id = interviewStep(row.workflow);
      if (id) steps.set(row.id, id);
    }
  });
  const eligible = rows.filter(row => row.moduleId === moduleId && row.id !== simulationRegistration && steps.has(row.id));
  if (eligible.length !== 1) return null;
  const row = eligible[0]!;
  const stepId = steps.get(row.id)!;
  if (!await mentorSkillAvailable(admin, row)) return null;
  const active = (await listBusinesses(admin, actor)).filter(b => !b.isArchived);
  const entry = { actor, moduleId, registration: row.id, stepId };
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
    || !snap.steps?.[stepId] || !draft.stepConfirmation?.[stepId]) return null;
  const version: number = snap.steps[stepId].version;
  const openQuestions = FIXED_QUESTIONS.filter(q => fields.includes(q.fieldId) && q.id !== 'benchmarks'
    && !draft.information[stepId]?.values?.[q.fieldId]?.value).flatMap(q => Object.values(q.question));
  return { ...entry, bound: { ...binding, openQuestions, businessId: target.businessId, version, confirmed: snap.steps[stepId].valid === true } };
}

export async function admitCoach(admin: SupabaseClient, user: SupabaseClient, actor: string,
  input: { coach?: Scope; moduleId: string; sessionId: string; stepId: string; requestId: string; text: string }) {
  const scope = input.coach;
  if (!scope || (input.text.startsWith('HOST_') && !isOpeningInput(input.text))) return null;
  const access = await coachAccess(admin, user, actor, scope);
  const b = access?.bound;
  if (!b || b.confirmed || input.moduleId !== access.moduleId || input.stepId !== access.stepId
    || input.sessionId !== b.sessionId || b.projectId !== scope.projectId || b.roundId !== scope.roundId
    || b.version !== scope.version) return null;
  if (isOpeningInput(input.text) && input.requestId !== openingRequestId(b.draftId, b.roundId, access.stepId, 'coach')) return null;
  return scope;
}

export function currentCoach(ctx: MentorContext, stepId: string, scope: Scope) {
  const step = ctx.work.steps[stepId];
  return ctx.mode === 'mentor' && ctx.draftId === scope.draftId && ctx.roundId === scope.roundId
    && ctx.projectId === scope.projectId && step?.version === scope.version && !step.valid;
}
