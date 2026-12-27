/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { displayDate } from '../display-date';
import { slotTakeInput, type GrowthSummary } from '@repo/api/src/shared/growth';

type Slot = GrowthSummary['slots'][number];
type Plan = Pick<GrowthSummary, 'businessId' | 'stage' | 'goals' | 'slots'>;

export function takeTopic(plan: Plan, input: {
  businessId: string; slotId: string; revision: number; workItemId: string; requestId: string;
  positioned: boolean; canProduce: boolean;
}) {
  const slot = plan.slots.find(row => row.id === input.slotId);
  if (!input.positioned || !input.canProduce || !plan.stage || plan.businessId !== input.businessId
    || !slot || slot.platforms.length !== 1 || slot.platforms[0] !== 'instagram'
    || !plan.goals.some(goal => goal.platform === 'instagram' && goal.weeks[0]! > 0)) {
    return { kind: 'locked' } as const;
  }
  if (slot.state === 'taken' && slot.workItemId) return { kind: 'resume', workItemId: slot.workItemId } as const;
  if (slot.state !== 'open' || slot.workItemId || slot.revision !== input.revision
    || plan.slots.some(row => row.workItemId === input.workItemId)) return { kind: 'conflict' } as const;
  const command = slotTakeInput.parse({
    requestId: input.requestId, businessId: plan.businessId, slotId: slot.id,
    expectedRevision: slot.revision, workItemId: input.workItemId,
  });
  return { kind: 'take', command } as const;
}

export function TopicStep({ slot, topic, onChoose }: {
  slot: Slot; topic: string | null; onChoose: (value: string) => void;
}) {
  return <form onSubmit={event => {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get('topic') ?? '').trim();
    if (value === topic) event.currentTarget.reset();
    else if (value) onChoose(value);
  }}>
    <h2>选题</h2>
    <p>{displayDate(slot.plannedOn)} · {slot.direction ?? '自选方向'} · Instagram</p>
    <label>这条视频想说什么？
      <input required name="topic" maxLength={200} defaultValue={topic ?? slot.title ?? ''} />
    </label>
    {topic && <p>换题后需重新确认包装、稿子和成片。已发布版本保留。</p>}
    <button type="submit">{topic ? '确认换题' : '用这个选题'}</button>
    <button type="reset">放弃编辑</button>
  </form>;
}
