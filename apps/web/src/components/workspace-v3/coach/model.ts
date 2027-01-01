/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { upstreamVersions } from '@/hooks/use-step-confirmation';
import type { StepConfirmation } from '../../../../../../packages/api/src/shared/opcStepConfirmation';
import type { ResolveInput } from '@/hooks/use-capture-resolve';
import { fieldMeta, stepConfirmationValues, stepProgress, visibleStep, type StepInformation, type FieldValue } from '@/components/opc/capture-state';

export type Target = { draftId: string; businessId: string };
export type Identity = Target & { actor: string; sessionId: string; roundId: string; projectId: string };
export type Gate = {
  actor: string; moduleId: string; stepId: string; stepIds?: string[]; registration: string;
  bound: (Omit<Identity, 'actor'> & { version: number; confirmed: boolean; openQuestions: string[] }) | null;
};
type State = { version: number; reviewVersion: number; valid: boolean; body?: string | null };
export type Draft = Omit<Identity, 'actor' | 'businessId'> & {
  positionBusinessId?: string; moduleId: string; mode: string; conversationDeleted?: boolean; accountRevision?: unknown;
  snapshot: { state: string;
    workflow?: { steps: { id: string; title: string; dependsOn?: string[]; minLength?: number; maxLength?: number }[] }; steps: Record<string, State> };
  information: Record<string, StepInformation>; stepConfirmation: Record<string, StepConfirmation>;
};
type Save = { draftId: string; stepId: string; requestId: string; expectedVersion: number; values: Record<string, FieldValue> };
export type Confirm = (input: Save & Pick<Draft, 'projectId' | 'sessionId' | 'roundId' | 'moduleId'> & {
  expectedReviewVersion: number; baseline: Save['values']; updates: Record<string, string>; upstream: Record<string, number>;
}) => Promise<{ ok: false; reason?: string } | { ok: true; draft?: Draft }>;
export type CoachIO = {
  access: (target?: Target) => Promise<Gate | null>;
  start: (input: { requestId: string; registration: string; mode: 'mentor'; businessId: null }) => Promise<Target>;
  read: (draftId: string) => Promise<Draft>;
  save: (input: Save) => Promise<unknown>;
  resolve: (input: ResolveInput) => Promise<unknown>;
  confirm?: Confirm;
  request: typeof fetch;
};

export function matches(id: Identity, gate: Gate | null, draft: Draft) {
  const b = gate?.bound;
  return !!b && id.actor === gate.actor && id.businessId === b.businessId && (draft.positionBusinessId == null || id.businessId === draft.positionBusinessId)
    && id.draftId === b.draftId && draft.draftId === id.draftId && id.sessionId === b.sessionId && id.sessionId === draft.sessionId
    && id.projectId === b.projectId && id.projectId === draft.projectId && id.roundId === b.roundId && id.roundId === draft.roundId
    && draft.moduleId === gate.moduleId && draft.mode === 'mentor' && !draft.accountRevision && !draft.conversationDeleted
    && draft.snapshot.state === 'draft' && draft.snapshot.steps[gate.stepId]?.version === b.version
    && draft.stepConfirmation[gate.stepId]?.stepConfirmed === b.confirmed && draft.snapshot.steps[gate.stepId]?.valid === b.confirmed;
}

export function review(draft: Draft, stepId: string) {
  const info = draft.information[stepId]!;
  const progress = stepProgress(info);
  const shown = visibleStep(info);
  const deferred = new Set(info.schema.filter(f => shown.values[f.id]?.status === 'deferred').map(f => f.id));
  const { values, problems } = stepConfirmationValues(info.schema, shown, deferred);
  const signal = draft.stepConfirmation[stepId]!;
  const corrections = Object.entries(draft.information).flatMap(([key, prior]) =>
    key === stepId || !draft.snapshot.steps[key]?.valid ? [] : prior.schema.flatMap(field => {
      const update = fieldMeta(prior, field.id).suggestion;
      return update ? [{ key, field, original: prior.values?.[field.id]?.value, update }] : [];
    }));
  const ready = !corrections.length && signal.stepReady && signal.requiredComplete && !signal.stepConfirmed && progress.ready
    && !progress.updates && !problems.length;
  return { info, signal, progress, shown, values, problems, ready, corrections };
}

export function lengthProblem(draft: Draft, stepId: string, body: string) {
  const step = draft.snapshot.workflow?.steps.find(s => s.id === stepId);
  const length = Array.from(body.replace(/\s/g, '')).length;
  if (step?.minLength != null && length < step.minLength)
    return '资料太短，请至少再补充 ' + (step.minLength - length) + ' 个字。';
  const full = Array.from(body).length;
  if (step?.maxLength != null && full > step.maxLength)
    return '资料太长，请至少精简 ' + (full - step.maxLength) + ' 个字符。';
  return '';
}

export function confirmation(draft: Draft, stepId: string, requestId: string) {
  const { info, shown, values, ready } = review(draft, stepId);
  if (!ready) throw new Error('changed');
  const { draftId, projectId, sessionId, roundId, moduleId } = draft;
  const { version, reviewVersion } = draft.snapshot.steps[stepId]!;
  return { draftId, projectId, sessionId, roundId, moduleId, stepId, requestId, values,
    upstream: upstreamVersions(draft.snapshot.workflow?.steps ?? [], stepId, draft.snapshot.steps),
    baseline: info.values ?? {}, updates: shown.updates, expectedVersion: version, expectedReviewVersion: reviewVersion };
}
