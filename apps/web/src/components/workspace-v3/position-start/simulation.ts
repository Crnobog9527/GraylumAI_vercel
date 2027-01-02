/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { stepBody } from '@/components/opc/capture-state';
import type { DraftData } from './confirmation';
import type { PlatformId } from '../workspace-types';
import { isPlatformId } from '../platforms';

// Keep pick order. Earlier YouTube answers may contain free-form notes after the name.
export function simulatedPlatforms(value: string): PlatformId[] {
  const names = value.trim().toLowerCase().split(/\s*[、,，·]\s*/);
  if (names.every(isPlatformId)) return new Set(names).size === names.length ? names : [];
  return /^youtube(?![a-z0-9])/i.test(value.trim()) ? ['youtube'] : [];
}

export function supportsSimulatedPlan(platform: string) {
  return simulatedPlatforms(platform).length > 0;
}

const fields = [
  [['goal', '目标'], ['topic', '赛道与内容'], ['audience', '人群']],
  [['platform', '平台'], ['reference', '对标']],
  [['limits', '投入与限制'], ['resources', '已有条件']],
] as const;

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object';

/** Only the three-step simulation document, with a server-confirmed absence of the report-generation workflow. */
export function isSimPositioning(value: unknown): boolean {
  if (!record(value) || value.conversationDeleted || value.accountRevision || !record(value.snapshot) || !record(value.information)) return false;
  const workflow = value.snapshot.workflow, information = value.information;
  if (!record(workflow) || workflow.id !== 'sim-blank-seven' || workflow.kind !== 'document' || workflow.reportGeneration !== false) return false;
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

// The simulation workflow publishes the user's confirmed sections. It has
// no generatedReport. Keep this separate from the paid report parser and data.
export function localPosition(value: unknown) {
  if (!isSimPositioning(value)) return null;
  const draft = value as DraftData;
  if (draft.snapshot.state !== 'published') return null;
  const values = draft.snapshot.workflow.steps.flatMap(step => {
    const info = draft.information[step.id];
    return info.schema.map(field => {
      const answer = info.values?.[field.id];
      return answer?.status === 'confirmed' ? answer.value.trim() : '';
    });
  });
  if (values.length !== 7 || values.some(field => !field)) return null;
  const [goal, topic, audience, platform, reference, limits, resources] = values;
  // Old published YouTube answers were free text, even when they looked like a list.
  const saved = record(value) ? value.simulationPlatforms : undefined;
  const platforms: PlatformId[] = Array.isArray(saved) && saved.every(isPlatformId)
    ? saved : /^youtube(?![a-z0-9])/i.test(platform) ? ['youtube'] : simulatedPlatforms(platform);
  return { goal, topic, audience, platform, platforms, reference, limits, resources };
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
