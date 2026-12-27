/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { stepBody } from '@/components/opc/capture-state';
import type { DraftData } from './confirmation';

const fields = [
  [['goal', '目标'], ['topic', '赛道与内容'], ['audience', '人群']],
  [['platform', '平台'], ['reference', '对标']],
  [['limits', '投入与限制'], ['resources', '已有条件']],
] as const;

export const isLocalSimulationHost = () =>
  typeof window !== 'undefined' && /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(window.location.origin);

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object';

/** Only the three-step e2e-sim document, with a server-confirmed absence of the report-generation workflow. */
export function isSimPositioning(value: unknown): boolean {
  if (!record(value) || value.conversationDeleted || value.accountRevision || !record(value.snapshot) || !record(value.information)) return false;
  const workflow = value.snapshot.workflow, information = value.information;
  if (!record(workflow) || workflow.id !== 'generic-test' || workflow.kind !== 'document' || workflow.reportGeneration !== false) return false;
  const steps = workflow.steps;
  return Array.isArray(steps) && steps.length === fields.length && fields.every((group, index) => {
    const key = 'step-' + index;
    const info = information[key];
    if (steps[index]?.id !== key || !record(info)) return false;
    const schema = info.schema;
    return Array.isArray(schema) && schema.length === group.length && group.every(([id, title], n) =>
      schema[n]?.id === id && schema[n]?.title === title && schema[n]?.required === true);
  });
}

type Key = (typeof fields)[number][number][0];

/** Match the reviewed field text against what artifact_publish_current will actually compile. */
export function simulationPreview(draft: DraftData) {
  if (!isSimPositioning(draft) || draft.snapshot.state !== 'draft' || Object.keys(draft.snapshot.steps).length !== fields.length) return null;
  const expectedSteps: Record<string, { version: number; reviewVersion: number }> = {};
  const facts = {} as Record<Key, string>;
  for (const [index, group] of fields.entries()) {
    const id = 'step-' + index;
    const state = draft.snapshot.steps[id];
    const info = draft.information[id];
    if (!state?.valid || !Number.isInteger(state.version) || !Number.isInteger(state.reviewVersion) || !info?.values
      || state.body !== stepBody(info.schema, info.values)) return null;
    expectedSteps[id] = { version: state.version, reviewVersion: state.reviewVersion };
    for (const [key] of group) {
      const item = info.values[key];
      if (item?.status !== 'confirmed' || !item.value.trim()) return null;
      facts[key] = item.value;
    }
  }
  const command = { action: 'publish' as const, projectId: draft.projectId, roundId: draft.roundId, expectedSteps };
  const signature = JSON.stringify([draft.draftId, draft.sessionId, command, facts]);
  return { facts, command, signature };
}
