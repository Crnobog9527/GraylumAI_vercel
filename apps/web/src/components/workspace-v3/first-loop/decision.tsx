/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { displayDate } from '../display-date';
import { useState } from 'react';
import { reviewDecideInput, type GrowthPublication, type GrowthSummary } from '@repo/api/src/shared/growth';

type Slot = GrowthSummary['slots'][number];
type Context = Pick<GrowthSummary, 'businessId' | 'slots' | 'tries'>;
export const OPENING_CHANGE = '开头先给成品切面的特写，再讲做法';
export type Decision = ReturnType<typeof reviewDecideInput.parse>;

export function decideOpening(context: Context, pub: GrowthPublication, target: Slot, input: {
  requestId: string; decision: 'accepted' | 'rejected'; asOf: string; businessId: string;
}) {
  const first = context.slots.find(slot => slot.workItemId === pub.workItemId);
  if (!first || first.state !== 'taken' || !first.platforms.includes(pub.platform) || context.businessId !== input.businessId
    || !pub.simulated || pub.platform !== 'instagram' || pub.state !== 'published' || !pub.postId) {
    throw new Error('SOURCE_CHANGED');
  }
  const slot = context.slots.find(item => item.id === target.id);
  const accepted = input.decision === 'accepted';
  if (accepted && (!slot || slot.id === first.id || slot.revision !== target.revision
    || slot.state !== 'open' || slot.workItemId || slot.platforms.length !== 1 || slot.platforms[0] !== pub.platform
    || slot.plannedOn < first.plannedOn || context.tries.some(row => row.state === 'accepted' && row.targetSlotId === slot.id))) {
    throw new Error('TARGET_CHANGED');
  }
  // No fabricated platform observations or real watch evidence. No existing lesson is altered.
  return reviewDecideInput.parse({
    requestId: input.requestId, businessId: input.businessId, publicationId: pub.id, expectedPublicationRevision: pub.revision, variable: 'opening',
    change: OPENING_CHANGE, metric: 'views', lessonId: null, decision: input.decision,
    basis: { watchedVideo: false, comparedPosts: 0, asOf: input.asOf, facts: [] },
    target: accepted ? { kind: 'slot', id: target.id, expectedRevision: target.revision, contentVersionId: null, copyVersionId: null } : null,
  });
}

export function OpeningStep({ next, decision, onDecide, onOpen }: {
  next: Slot; decision: Decision | null; onDecide: (choice: Decision['decision']) => void; onOpen: () => void;
}) {
  const [preview, setPreview] = useState(false);
  if (decision) return <section>
    <h2>{decision.decision === 'accepted' ? '已采纳 · 待验证' : '已拒绝 · 原计划不变'}</h2>
    <button onClick={onOpen}>打开第二条</button>
  </section>;
  return <section>
    <h2>第二条换开头</h2>
    <p>{OPENING_CHANGE}。仅供试验，模拟结果不计入经验胜负。</p>
    {preview ? <>
      <p>将用于 {displayDate(next.plannedOn)} 的「{next.title}」。保留选题和日期，只添加开头建议。</p>
      <button onClick={() => onDecide('accepted')}>确认采纳</button> <button onClick={() => setPreview(false)}>返回</button>
    </> : <button onClick={() => setPreview(true)}>预览第二条</button>}
    {' '}<button onClick={() => onDecide('rejected')}>不采纳</button>
  </section>;
}

export function NextOpening({ slot, source, title, decision }: {
  slot: Slot; source: GrowthPublication; title: string; decision: Decision;
}) {
  if (decision.decision !== 'accepted' || decision.target?.kind !== 'slot' || decision.target.id !== slot.id
    || source.id !== decision.publicationId || !slot.platforms.includes(source.platform)) return null;
  return <aside>
    <h2>待验证 · 只换开头</h2>
    <p>{decision.change}</p>
    <p>来自第一条「{title}」的 Instagram 模拟复盘。尚无真实效果证据。</p>
  </aside>;
}
