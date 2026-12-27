/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { localDate, stageWeek, type GrowthSummary } from '@repo/api/src/shared/growth';
import { weekRows } from '../week-rail';
import type { PlatformScope } from '../workspace-types';
import s from './goals.module.css';

type Props = { facts: GrowthSummary; scope: PlatformScope };

export function updateStreak(facts: GrowthSummary, scope: PlatformScope) {
  const { stage, today } = facts;
  if (!stage || facts.publications.length >= 200) return null;
  const weeks = new Set<number>();
  for (const row of facts.publications) {
    if (row.simulated || row.state !== 'published' || (scope !== 'all' && row.platform !== scope)) continue;
    if (!row.publishedAt) return null;
    const date = localDate(row.publishedAt, stage.timeZone);
    const week = stageWeek(stage.startsOn, date);
    if (week && date <= today) weeks.add(week);
  }
  const current = stageWeek(stage.startsOn, today);
  // Do not end a streak just because the current week hasn't finished yet.
  let last = current ?? (today < stage.startsOn ? 0 : 4);
  if (current && !weeks.has(current)) last--;
  let count = 0;
  while (weeks.has(last--)) count++;
  return count;
}

export function planProgress(facts: GrowthSummary, scope: PlatformScope) {
  const slots = weekRows(facts, scope);
  const sent = facts.publications.filter(p => p.state === 'published' && (scope === 'all' || scope === p.platform));
  const published = slots.filter(slot => slot.published);
  const directions = (rows: typeof slots) => new Set(rows.flatMap(slot => slot.direction ? [slot.direction] : [])).size;
  // A settled comparison is evidence of carrying out a change. Merely accepting the suggestion isn't.
  const tried = facts.tries.filter(t => (scope === 'all' || scope === t.platform) && !t.sourceDeleted &&
    sent.some(p => p.id === t.publicationId && p.platform === t.platform && !p.simulated) &&
    (t.state === 'accepted' || t.state === 'settled') && slots.some(slot => slot.platforms.includes(t.platform) &&
      (t.targetSlotId === slot.id || (!!slot.workItemId && t.targetWorkItemId === slot.workItemId))));
  const changed = tried.filter(t => t.state === 'settled' && t.outcome && t.outcome !== 'insufficient' &&
    sent.some(p => p.workItemId === t.targetWorkItemId && p.platform === t.platform && !p.simulated));
  return {
    published: published.length, total: slots.length, simulated: slots.filter(slot => slot.simulated).length, directions: directions(slots),
    tested: directions(published), tried: tried.length, changed: changed.length,
  };
}

export function TaskProgress({ facts, scope }: Props) {
  const p = planProgress(facts, scope);
  if (!p.total) return <p>还没有排入计划的作品。</p>;
  const tasks = [
    { label: '发满计划里的作品', why: '保持更新，让观众有机会再看到你', count: p.published, total: p.total },
    { label: '试过不同的内容方向', why: '看哪种内容更适合这群观众', count: p.tested, total: p.directions },
    { label: '按复盘改过并验证', why: '确认这一处调整有没有用', count: p.changed, total: p.tried },
  ];
  if (facts.publications.length >= 200) return <p>只读到最近 200 条发布记录，暂时无法确认任务进度。</p>;
  return <ul className={s.progressRows}>
    {tasks.filter(task => task.total).map(task => <li key={task.label}>
      <div>{task.label}<small>{task.why}</small></div>
      <span className={s.track}><i style={{ width: task.count / task.total * 100 + '%' }} /></span>
      <span>{task.count} / {task.total}</span>
    </li>)}
  </ul>;
}
