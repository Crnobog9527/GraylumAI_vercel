/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { PlanCalendar, PlanReview } from '@repo/api/src/shared/growth';
import { displayDate } from '../display-date';
import { PLATFORMS } from '../platforms';
import { MonthGrid } from '../positioning/month-grid';
import { names, project, title, type Row } from './plan-proposal';
import s from './plan-review.module.css';

const variables = {
  opening: '开头', title: '标题', cover: '封面', ending: '结尾', length: '长度', topic: '选题',
  format: '形式', time: '时间', direction: '方向', other: '其他',
};
function Value({ row }: { row?: Row | PlanReview['changes'][number] }) {
  if (!row) return <span>未安排</span>;
  if ('remove' in row && row.remove) return <span>撤回这条新增计划</span>;
  return <div><b>{title(row)}</b>
    {row.title && row.direction && <div>方向 · {row.direction}</div>}
    <div>{displayDate(row.plannedOn)} · {names(row)}</div>
    {row.state === 'skipped' ? '已跳过，不再提醒' : row.reminderEnabled ? '当天提醒' : '提醒已关，保留计划'}
  </div>;
}

export function PlanDiff({ base, view }: { base: PlanCalendar; view: PlanReview }) {
  const before = project(base);
  const after = project(base, view);
  return <>
    {view.changes.map(row => {
      const original = base.slots.find(r => r.slotId === row.slotId);
      const trial = view.trials.find(t => t.slotId === row.slotId);
      return <div key={row.slotId} className={s.compare}>
        <div><small>现在</small><Value row={original} /></div>
        <div><small>确认后</small><Value row={row} /></div>
        {trial && <p className={s.note}>{view.undoOf ? '同时恢复原试验' : '同时撤下试验'} · {PLATFORMS[trial.platform].name} · {variables[trial.variable]}</p>}
        {!view.undoOf && original?.state === 'skipped' && <p className={s.note}>重新安排只恢复计划，不恢复之前撤下的试验。</p>}
      </div>;
    })}
    {view.goals.map(g => <div key={g.platform}>{PLATFORMS[g.platform].name} 每周目标　
      {base.goals.find(b => b.platform === g.platform)?.weeks.join(' / ') ?? '未设置'} → {g.weeks.join(' / ')}</div>)}
    <div>剩余空位 {before.free.length} → {after.free.length} 天　有效提醒 {before.reminders} → {after.reminders} 条</div>
    <details>
      <summary>查看调整后的四周计划</summary>
      <p>{after.intro}共 {after.directions} 个方向，剩余 {after.weekends} 个周末日有安排。</p>
      <p>空位 · {after.free.map(d => displayDate(d.day)).join('、') || '没有空位'}</p>
      {after.distribution.map(gap => <p key={gap}>{gap}</p>)}
      <MonthGrid startsOn={base.days[0].day} slots={after.rows} compact />
    </details>
    {!view.goals.length && <small>本次不调整平台目标。</small>}
  </>;
}
