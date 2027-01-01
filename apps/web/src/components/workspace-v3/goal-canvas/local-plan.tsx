/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import type { ReactNode } from 'react';
import { ConfirmedPlan } from '@/components/opc/positioning-report/published-goals';
import { supportsSimulatedPlan, type localPosition } from '../position-start/simulation';
import { localNodes, localResults, PositionCanvas } from '../position-start/canvas';

export type LocalPosition = NonNullable<ReturnType<typeof localPosition>>;

// Plan limits count UTF-16 units. Do not send a split emoji to the database.
const topicPrefix = (topic: string, limit: number) => topic.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '');

export function LocalPlan({ draftId, version, position, busy, canPlan, hasGoal, reconfirm }: {
  draftId: string; version: string; position: LocalPosition; busy: boolean; canPlan: boolean; hasGoal: boolean; reconfirm: ReactNode;
}) {
  const source = { platform: 'youtube' as const, positioningVersionId: version, directions: [topicPrefix(position.topic, 80)],
    firstTitle: topicPrefix(position.topic, 120) };
  return <PositionCanvas current={5} planPending={hasGoal && canPlan && !reconfirm}
    complete={!canPlan && !reconfirm} results={localResults(position, true)} simulation
    nodes={[...localNodes(position, true), <section key="plan">
      {!supportsSimulatedPlan(position.platform) ? <p>当前模拟仅支持 YouTube。</p> :
        reconfirm ?? (canPlan && <ConfirmedPlan key={version} draftId={draftId} source={source}
          busy={busy} canvas={hasGoal ? 'plan' : 'goal'} />)}
    </section>]} />;
}
