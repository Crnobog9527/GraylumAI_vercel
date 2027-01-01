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
function reminderDay(day: string | null, today: string) {
  if (!day) return '没有提醒';
  const year = day.slice(0, 4);
  return (year === today.slice(0, 4) ? '' : year + '年') + displayDate(day);
}

export function ReminderDiff({ name, reminder, today, zone }: {
  name: string; reminder: NonNullable<PlanReview['reminder']>; today: string; zone: string;
}) {
  return <>
    <h3>{name}</h3>
    <div className={s.compare}>
      <div><small>现在</small>{reminderDay(reminder.before, today)}</div>
      <div><small>确认后</small><strong>{reminderDay(reminder.after, today)}</strong></div>
    </div>
    <small>提醒日按 {zone} 计算，不改变作品的发布时间。</small>
  </>;
}

function Value({ row, original }: { row?: Row | PlanReview['changes'][number]; original?: Row }) {
  if (!row) return <span>未安排</span>;
  if ('remove' in row && row.remove) return <strong>撤回这条新增计划</strong>;
  const changed = original && (row.state !== original.state || row.reminderEnabled !== original.reminderEnabled);
  return <div>
    <div data-changed={!!original && title(row) !== title(original)}>{title(row)}</div>
    {row.title && (row.direction || original?.direction) && <div data-changed={!!original && row.direction !== original.direction}>
      方向 · {row.direction || '未设置'}
    </div>}
    <div><span data-changed={!!original && row.plannedOn !== original.plannedOn}>{displayDate(row.plannedOn)}</span>
      {' · '}<span data-changed={!!original && names(row) !== names(original)}>{names(row)}</span></div>
    <div data-changed={changed}>{row.state === 'skipped' ? '已跳过，不再提醒' : row.reminderEnabled ? '当天提醒' : '提醒已关，保留计划'}</div>
  </div>;
}

export function PlanDiff({ base, view, omitted }: { base: PlanCalendar; view: PlanReview; omitted: string[] }) {
  const before = project(base);
  const after = project(base, view);
  return <>
    {view.changes.map(row => {
      const original = base.slots.find(r => r.slotId === row.slotId);
      const trials = view.trials.filter(t => t.slotId === row.slotId);
      return <div key={row.slotId} className={s.compare}>
        <div><small>现在</small><Value row={original} /></div>
        <div><small>确认后</small><Value row={row} original={original} /></div>
        {trials.map(trial => <p key={trial.id} className={s.note}>
          确认后，{PLATFORMS[trial.platform].name} 上的「{variables[trial.variable]}」试验会一起{view.undoOf ? '恢复' : '撤下'}。
        </p>)}
        {!view.undoOf && original?.state === 'skipped' && <p className={s.note}>重新安排只恢复计划，不恢复之前撤下的试验。</p>}
      </div>;
    })}
    {omitted.length > 0 && <details>
      <summary>这次不补排 {omitted.length} 条 · 查看原因</summary>
      {omitted.map((item, i) => <p key={i}>{item}</p>)}
    </details>}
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
