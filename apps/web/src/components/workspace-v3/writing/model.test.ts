/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import type { GrowthSummary } from '@repo/api/src/shared/growth';
import { planSlots, type Slot } from '../delivery/plan';
import { copyPatch, findWork, planTitle, withWorkNames, startIssue, suggestions, titleIdeas } from './model';

const slot: Slot = {
  id: 'slot', plannedOn: '2026-12-30', title: '如何种好薄荷', direction: null,
  platforms: ['instagram'], state: 'open', workItemId: null, revision: 1,
};

it('limits the branch list to the platform and orders by date without changing the plan', () => {
  const facts = { slots: [slot, { ...slot, id: 'earlier', plannedOn: '2026-12-29' },
    { ...slot, state: 'removed' }, { ...slot, state: 'skipped' }, { ...slot, platforms: ['x'] }] } as GrowthSummary;
  expect(planSlots(facts, 'instagram').map(row => row.id)).toEqual(['earlier', 'slot']);
  expect(facts.slots[0]).toBe(slot);
});

it('shows accepted advice only for its exact slot or linked work and platform', () => {
  const choice = { state: 'accepted', platform: 'instagram', targetSlotId: 'slot', targetWorkItemId: null };
  const facts = { tries: [choice, { ...choice, targetSlotId: 'other' }, { ...choice, state: 'withdrawn' },
    { ...choice, targetWorkItemId: 'unlinked' }, { ...choice, platform: 'x' },
    { ...choice, targetSlotId: null, targetWorkItemId: 'work' }] } as GrowthSummary;
  expect(suggestions(facts, slot, 'all')).toEqual([choice]);
  expect(suggestions(facts, slot, 'x')).toHaveLength(0);
  expect(suggestions(facts, { ...slot, workItemId: 'work' }, 'instagram')).toHaveLength(2);
});

it('keeps all ten local templates inside the title contract without splitting a surrogate pair', () => {
  const options = titleIdeas('🍀'.repeat(80));
  expect(new Set(options).size).toBe(10);
  for (const value of options) {
    expect(value.length).toBeLessThanOrEqual(160);
    expect(decodeURIComponent(encodeURIComponent(value))).toBe(value);
  }
});

it('sends changed fields only, distinguishes clearing from omission and refuses empty snapshots', () => {
  const saved = { title: '薄荷', description: '种植', version: 5 };
  expect(copyPatch(saved, ' 薄荷 ', '种植')).toBeNull();
  expect(copyPatch(saved, '薄荷', ' ')).toEqual({ description: '' });
  expect(copyPatch(saved, '薄荷浇水', '种植')).toEqual({ title: '薄荷浇水' });
  expect(copyPatch(saved, '', '')).toBeNull();
  expect(copyPatch(saved, '薄荷', '字'.repeat(5001))).toBeNull();
});

it('excludes archived, deleted and other-account work', () => {
  const work = { workItemId: 'w', title: '薄荷', contentType: 'article', content: [], sourceAvailable: true };
  const library = { businesses: [{ businessId: 'b', accounts: [{ items: [work,
    { ...work, workItemId: 'a', archived: true }, { ...work, workItemId: 'd', deleted: true }] }] }] };
  expect(findWork(library, 'b', 'w')).toBe(work);
  expect(findWork(library, 'other', 'w')).toBeUndefined();
  expect(findWork(library, 'b', 'a')).toBeUndefined();
  expect(findWork(library, 'b', 'd')).toBeUndefined();
});

it('explains a rejected creation and reports uncertainty only for unknown errors', () => {
  expect(startIssue(Error('GROWTH_POSITIONING_REQUIRED'))).toContain('最新定稿');
  expect(startIssue(Error('GROWTH_VERSION_CONFLICT'))).toContain('计划已变化');
  expect(startIssue(Error('GROWTH_PLATFORM_MISMATCH'))).toContain('平台账号');
  expect(startIssue(Error('GROWTH_NOT_FOUND'))).toContain('计划或作品');
  expect(startIssue(Error('TIMEOUT'))).toContain('还没确认');
});

it('keeps report matching on the planned title while displaying only active same-brand work names', () => {
  const work = { workItemId: 'w', title: '新名', contentType: 'article', content: [], sourceAvailable: true };
  const library = { businesses: [
    { businessId: 'other', accounts: [{ items: [{ ...work, title: '其他品牌' }] }] },
    { businessId: 'b', accounts: [{ items: [work, { ...work, workItemId: 'd', deleted: true }] }] },
  ] };
  const taken = { ...slot, state: 'taken', workItemId: 'w' };
  const facts = { businessId: 'b', slots: [slot, taken, { ...taken, title: null }, { ...taken, workItemId: 'd' }] } as GrowthSummary;
  const loading = withWorkNames(facts, '正在读取作品名…');
  expect(loading.slots[0]).toBe(slot);
  expect(loading.slots[1]?.title).toBe('正在读取作品名…');
  expect(loading.slots.map(planTitle)).toEqual([slot.title, slot.title, undefined, slot.title]);
  const view = withWorkNames(facts, library);
  expect(view.slots.map(row => row.title)).toEqual([slot.title, '新名', '新名', slot.title]);
  expect(view.slots.map(planTitle)).toEqual([slot.title, slot.title, undefined, slot.title]);
  expect(facts.slots[1]?.title).toBe(slot.title);
  expect(withWorkNames(facts, undefined)).toBe(facts);
});
