/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { takeTopic, TopicStep } from './topic';
import type { GrowthSummary } from '@repo/api/src/shared/growth';

const id = () => crypto.randomUUID();
const input = { businessId: id(), slotId: id(), requestId: id(), revision: 3, workItemId: id(), positioned: true, canProduce: true };
const slot: GrowthSummary['slots'][number] = {
  id: input.slotId, revision: 3, state: 'open', plannedOn: '2026-12-26', platforms: ['instagram'], direction: null, title: null, workItemId: null,
};
const plan: Parameters<typeof takeTopic>[0] = {
  businessId: input.businessId, slots: [slot],
  stage: { id: id(), number: 1, startsOn: slot.plannedOn, revision: 1, planRevision: 2, timeZone: 'Asia/Shanghai' },
  goals: [{ id: id(), version: 1, weeks: [1200,1380,1620,1800], platform: 'instagram', source: 'suggested', positioningVersionId: id(), confirmedAt: new Date().toISOString() }],
};
it('takes exactly the selected slot and resumes its existing work after retry', () => {
  expect(takeTopic(plan, input)).toMatchObject({kind: 'take', command: {expectedRevision: 3, requestId: input.requestId, slotId: slot.id}});
  expect(takeTopic({...plan, slots: [{...slot, state: 'taken', revision: 4, workItemId: input.workItemId}]}, {...input, workItemId: id()}))
    .toEqual({kind: 'resume', workItemId: input.workItemId});
});
it('blocks incomplete, stale, inaccessible and multi-platform plans', () => {
  for (const change of [{canProduce: false}, {positioned: false}, {businessId: id()}, {slotId: id()}]) {
    expect(takeTopic(plan, {...input, ...change}).kind).toBe('locked');
  }
  expect(takeTopic({...plan, goals: []}, input).kind).toBe('locked');
  expect(takeTopic({...plan, slots: [{...slot, platforms: ['instagram','x']}]}, input).kind).toBe('locked');
  expect(takeTopic(plan, {...input, revision: 2}).kind).toBe('conflict');
  expect(takeTopic({...plan, slots: [{...slot, state:'skipped'}]}, input).kind).toBe('conflict');
});

it('offers a native reset even after the topic has been chosen', () => {
  const html = renderToStaticMarkup(createElement(TopicStep, { slot, topic: '已选题目', onChoose: () => {} }));
  expect(html).toContain('type="reset">放弃编辑');
});
it('does not take another platform or reuse a work already assigned elsewhere', () => {
  expect(takeTopic({ ...plan, slots: [{ ...slot, platforms: ['tiktok'] }] }, input).kind).toBe('locked');
  const occupied = { ...slot, id: id(), state: 'taken' as const, workItemId: input.workItemId };
  expect(takeTopic({ ...plan, slots: [slot, occupied] }, input).kind).toBe('conflict');
});
