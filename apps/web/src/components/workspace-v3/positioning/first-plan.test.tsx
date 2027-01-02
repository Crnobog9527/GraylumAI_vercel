/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { planSource } from '@/components/opc/positioning-report/published-goals';
import { FirstPlan, firstPlan, planCommand } from './first-plan';

const businessId = crypto.randomUUID();
const positioningVersionId = crypto.randomUUID();
const asOf = '2026-12-26T01:30:00Z';
const stage = { id: crypto.randomUUID(), number: 1, revision: 1, planRevision: 0, startsOn: '2026-12-26', timeZone: 'Asia/Shanghai' };
const goal = { id: crypto.randomUUID(), platform: 'instagram' as const, weeks: [1200,1380,1620,1800],
  positioningVersionId, confirmedAt: asOf, source: 'suggested' as const, version: 1 };
const summary = { businessId, asOf, stage, goals: [goal], slots: [] };
const context = { summary, businessId, positioningVersionId, platform: goal.platform, goalVersion: 1,
  directions: ['过程', '问题'], firstTitle: '第一条', subscribed: true };
it('shows a read-only preview and creates twelve single-platform slots only for a confirmed plan', () => {
  const save = vi.fn();
  const preview = renderToStaticMarkup(<FirstPlan {...context} save={save}/>);
  expect(preview).toContain('采用这个安排');
  expect(preview).toContain('怎样算有结论');
  expect(preview).toContain('12月27日 周日');
  expect(preview.match(/等前两周的数据定方向/g)).toHaveLength(6);
  expect(preview.match(/<b>第 [1-4] 周<\/b>/g)).toEqual([1, 2, 3, 4].map(n => `<b>第 ${n} 周</b>`));
  expect(preview).toContain('试开头：只在靠前的两个方向里，换第一句');
  expect(preview).toContain('试节奏：只换前 10 秒的画面节奏');
  expect(preview).toContain('做过 3 条、又有 5 条没这样做的可比，才算数。1–2 条只当观察。模拟发布不计入结果。');
  expect(save).not.toHaveBeenCalled();
  const command = planCommand(context)!;
  expect(command).toMatchObject({ businessId, stageId: stage.id, expectedPlanRevision: 0 });
  expect(new Set(command.changes.map(change => change.slotId)).size).toBe(12);
  const slots = firstPlan(context)!;
  expect(slots.map(s => s.plannedOn)).toEqual(['2026-12-27','2026-12-29','2026-12-31','2027-01-03','2027-01-05','2027-01-07',
    '2027-01-10','2027-01-12','2027-01-14','2027-01-17','2027-01-19','2027-01-21']);
  expect(slots[0]).toMatchObject({ platforms: ['instagram'], title: '第一条' });
  expect(slots.slice(6).every(s => s.direction === null && s.title === null)).toBe(true);
});
it('keeps one direction and varies examples when there is only one distinct direction', () => {
  const preview = renderToStaticMarkup(<FirstPlan {...context} directions={['过程', '过程']} save={vi.fn()}/>);
  expect(preview).toContain('前两周试选题，第 3 周试开头，第 4 周试节奏。');
  expect(preview).toContain('试选题：方向不变，每条换一个例子');
  expect(preview).toContain('试选题：继续换例子，苗头好的再发一条');
  expect(preview).toContain('试开头：只在苗头好的选题里，换第一句');
  expect(preview.match(/等前两周的数据定选题/g)).toHaveLength(6);
  expect(preview).not.toMatch(/每条换一个方向|两个方向|定方向/);
});
it('describes paragraph rhythm for a partial X plan', () => {
  const later = { ...summary, asOf: '2027-01-02T01:30:00Z', goals: [{ ...goal, platform: 'x' as const }] };
  const preview = renderToStaticMarkup(<FirstPlan {...context} platform="x" summary={later} save={vi.fn()}/>);
  expect(preview).toContain('只安排明天起的剩余日期。');
  expect(preview).toContain('试节奏：只换段落长短');
  expect(preview).not.toContain('画面节奏');
});
it('rejects absent, stale, expired, foreign or already used contexts before writing', () => {
  for (const patch of [{ subscribed: false }, { businessId: crypto.randomUUID() }, { goalVersion: 2 },
    { positioningVersionId: crypto.randomUUID() }, { directions: [] }, { firstTitle: ' ' },
    { summary: { ...summary, stage: null } }, { summary: { ...summary, goals: [] } },
    { summary: { ...summary, asOf: '2027-01-23T01:30:00Z' } },
    { summary: { ...summary, stage: { ...stage, planRevision: 1 } } }])
    expect(planCommand({ ...context, ...patch })).toBeNull();
});
it('resumes on the original calendar, labels the first remaining day and reports expiry accurately', () => {
  for (const [today, next, count] of [['2026-12-28','2026-12-29',11], ['2027-01-02','2027-01-03',9],
    ['2027-01-21','2027-01-22',1]] as const) {
    const later = { ...context, summary: { ...summary, asOf: today + 'T01:30:00Z' } };
    expect(firstPlan(later)?.[0]).toMatchObject({ plannedOn: next, title: '第一条' });
    expect(planCommand(later)?.changes).toHaveLength(count);
    expect(firstPlan(later)?.filter(s => s.plannedOn >= '2027-01-09').every(s => !s.direction)).toBe(true);
  }
  const late = { ...summary, asOf: '2027-01-23T01:30:00Z' };
  expect(renderToStaticMarkup(<FirstPlan {...context} summary={late} save={vi.fn()}/>)).toContain('下一阶段');
  expect(renderToStaticMarkup(<FirstPlan {...context} directions={['长'.repeat(81)]} save={vi.fn()}/>)).toContain('80 字');
});
it('shows confirmation after a persisted plan is reloaded', () => {
  const saved = { ...summary, stage: { ...stage, planRevision: 1 },
    slots: firstPlan(context)!.map(slot => ({ ...slot, id: crypto.randomUUID(), revision: 1, state: 'open' as const, workItemId: null })) };
  expect(renderToStaticMarkup(<FirstPlan {...context} summary={saved} save={vi.fn()}/>)).toContain('首月计划已确认');
  expect(planCommand({ ...context, summary: saved })).toBeNull();
});

it('saves the six previewed titles by pillar and leaves later experiments open', () => {
  const topics = [
    { title: '第一条', pillar: '过程' }, { title: '拉坯', pillar: '过程' }, { title: '杯把', pillar: '过程' },
    { title: '裂纹', pillar: '问题' }, { title: '气泡', pillar: '问题' }, { title: '漏水', pillar: '问题' },
  ];
  const source = { ...context, topics };
  const slots = firstPlan(source)!;
  expect(slots.slice(0, 6).map(s => s.title)).toEqual(['第一条', '裂纹', '拉坯', '气泡', '杯把', '漏水']);
  expect(slots.slice(6).every(s => !s.title && !s.direction)).toBe(true);
  const changes = planCommand(source)!.changes;
  expect(changes.map(change => change.op === 'add' && change.slot)).toEqual(slots);
  const html = renderToStaticMarkup(<FirstPlan {...source} save={vi.fn()} />);
  for (const { title } of topics) expect(html).toContain(title);
  expect(html).not.toContain('按方向补题');
});

it('uses distinct examples for sparse reports and identifies suggestions without changing the original title', () => {
  const input = { ...context, directions: ['过程'], topics: [{ title: '第一条' }, { title: '第一条' }, { title: '手捏杯' }] };
  const slots = firstPlan(input)!;
  expect(slots[0]!.title).toBe('第一条');
  expect(slots[1]!.title).toBe('手捏杯');
  expect(new Set(slots.slice(0, 6).map(s => s.title)).size).toBe(6);
  const html = renderToStaticMarkup(<FirstPlan {...input} save={vi.fn()} />);
  expect(html.match(/按方向补题/g)).toHaveLength(4);
});

it('links only current usable report titles to their declared directions and respects edited fields', () => {
  const data = { platforms: [{ platform: 'Instagram', role: 'main' }], content: { pillars: ['过程', '问题', '过程 '] },
    topics: [{ title: ' ', pillar: '过期' }, { title: '😀'.repeat(81) }, { title: ' 气泡 ', pillar: '问题' },
      { title: '拉坯', pillar: '过程' }, { title: '气泡', pillar: '问题' }, { title: '修坯' }] };
  const report = (textEdited: string[]) => ({ available: true, id: positioningVersionId,
    report: { generatedReport: { data: { data, textEdited } } } });
  for (const field of ['topics', 'content', 'platforms']) expect(planSource(report([field]))).toBeNull();
  const source = planSource(report([]))!;
  expect(source.directions).toEqual(['问题', '过程']);
  const rows = firstPlan({ ...context, ...source })!;
  expect(rows.slice(0, 3).map(s => s.title)).toEqual(['气泡', '拉坯', '修坯']);
  expect(rows.slice(0, 6).every(row => row.title && row.title.length <= 160)).toBe(true);
  expect(new Set(rows.slice(0, 6).map(s => s.title)).size).toBe(6);
});

it('matches every platform regardless of database order and refuses stale or missing secondary goals', () => {
  const x = { ...goal, id: crypto.randomUUID(), platform: 'x' as const, version: 2 };
  const both = { ...context, platforms: [goal.platform,x.platform], summary: { ...summary, goals: [x,goal] } };
  expect(firstPlan(both)?.[0].platforms).toEqual(['instagram','x']);
  expect(firstPlan({ ...both, summary })).toBeNull();
  const bindings = { instagram: crypto.randomUUID(), x: crypto.randomUUID() };
  const bound = { ...both.summary, bindings, goals: [{ ...x, bindingId: bindings.x }, { ...goal, bindingId: bindings.instagram }] };
  expect(firstPlan({ ...both, summary: bound })).toHaveLength(12);
  expect(firstPlan({ ...both, summary: { ...bound, bindings: { ...bindings, x: crypto.randomUUID() } } })).toBeNull();
  for (const bad of [{ positioningVersionId: crypto.randomUUID() }, { weeks:[0,0,0,0] }])
    expect(firstPlan({ ...both, summary: { ...summary, goals: [goal, { ...x, ...bad }] } })).toBeNull();
});

it('includes a later active goal in every first slot without changing the report order or formal reports', () => {
  const bindings = { instagram: crypto.randomUUID(), x: crypto.randomUUID() };
  const x = { ...goal, id: crypto.randomUUID(), platform: 'x' as const, bindingId: bindings.x };
  const added = { ...summary, bindings, goals: [x, { ...goal, bindingId: bindings.instagram }] };
  const input = { ...context, platforms: [goal.platform], summary: added };
  const changes = planCommand(input)!.changes;
  expect(changes).toHaveLength(12);
  for (const change of changes) expect(change).toMatchObject({ slot: { platforms: ['instagram','x'] } });
  expect(renderToStaticMarkup(<FirstPlan {...input} save={vi.fn()} />)).toContain('Instagram、X · 首月计划');
  expect(firstPlan({ ...context, summary: added })).toBeNull();
  for (const invalid of [{ bindingId: crypto.randomUUID() }, { weeks: [0,0,0,0] }, { positioningVersionId: crypto.randomUUID() }]) {
    const goals = [{ ...x, ...invalid }, added.goals[1]!];
    expect(firstPlan({ ...input, summary: { ...added, goals } })?.[0].platforms).toEqual(['instagram']);
  }
});
