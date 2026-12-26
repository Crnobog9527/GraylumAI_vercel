/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { type GrowthSummary } from '@repo/api/src/shared/growth';
import type { Decision } from './decision';
import type { Draft } from './draft';
import type { Simulation } from './publish';
import type { Recording } from './video';
import type { TrialWatch } from './watch';

const id = (n: number) => '40000000-0000-4000-8000-' + String(n).padStart(12, '0');
export const businessId = id(1);
export const goal = 1200;
export const plan: Pick<GrowthSummary, 'businessId' | 'stage' | 'goals' | 'slots' | 'tries'> = {
  businessId, stage: { id: id(2), number: 1, startsOn: '2026-12-26', timeZone: 'Asia/Shanghai', revision: 1, planRevision: 1 },
  goals: [{ id: id(3), platform: 'instagram', weeks: [goal, 1380, 1620, 1800], version: 1, source: 'suggested',
    positioningVersionId: id(4), confirmedAt: '2026-12-26T00:00:00Z' }],
  slots: ['巴斯克蛋糕为什么不开裂', '出炉后别急着脱模'].map((title, i) => ({
    id: id(5 + i), title, revision: 1, platforms: ['instagram'], state: 'open', workItemId: null,
    plannedOn: i ? '2026-12-29' : '2026-12-26', direction: '过程揭秘',
  })),
  tries: [],
};

export type Exercise = {
  revision: number;
  workItemId: string | null;
  topic: string | null;
  draft: Draft;
  recording: Recording | null;
  publishedVideo: Recording | null;
  sim: Simulation | null;
  watch: TrialWatch | null;
  decision: Decision | null;
  second: boolean;
  nextTopic: string | null;
  nextDraft: Draft;
};

export function blank(): Exercise {
  return { revision: 0, workItemId: null, topic: null, draft: { packaging: null, script: null },
    recording: null, publishedVideo: null, sim: null, watch: null, decision: null, second: false,
    nextTopic: null, nextDraft: { packaging: null, script: null } };
}
