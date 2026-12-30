/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { addDays, type PlanCalendar, type PlanChange } from '@repo/api/src/shared/growth';
import { monthDay } from '../display-date';
import { editable, move, reason, title, type Row } from './plan-proposal';
import { weeklyDates } from './weekly-dates';
import s from './plan-review.module.css';

function fixedReason(row: Row) {
  const states = row.publications?.map(p => p.status) ?? [];
  if (states.includes('unknown')) return '结果待核';
  if (states.includes('published')) return '已发布';
  if (states.some(v => v !== 'preparing' && v !== 'failed' && v !== 'cancelled')) return '已排期或提交中';
  if (row.state === 'taken' || row.workId) return '已接手';
  return row.reason ? reason[row.reason] : '不可调整';
}

export function monthOptions(base: PlanCalendar) {
  const active = base.slots.filter(r => r.state === 'open' || r.state === 'taken');
  const rows = active.filter(r => editable(r) && !r.workId && !r.publications?.length)
    .sort((a,b) => a.plannedOn.localeCompare(b.plannedOn) || a.slotId.localeCompare(b.slotId));
  const fixed = active.filter(r => !rows.includes(r));
  const omitted = fixed.map(r => title(r) + ' · ' + fixedReason(r));
  const days = base.days.map(d => d.day);
  const first = days.findIndex(day => day > base.today);
  const remaining = first < 0 ? [] : days.slice(first);
  const free = remaining.filter(day => !fixed.some(r => r.plannedOn === day));
  const late = rows.filter(r => r.plannedOn < base.today).length;
  const seen = new Set(fixed.filter(r => r.state === 'taken').map(r => r.direction));
  const repeats = rows.filter(r => {
    if (!r.direction) return false;
    if (seen.has(r.direction)) return true;
    seen.add(r.direction);
    return false;
  });

  function proposal(name: string, hint: string, keep: Row[], dates: string[]) {
    const changes: PlanChange[] = [];
    const blocked = !rows.length ? '没有可重排的选题' : !remaining.length ? '本阶段已没有明天之后的日期'
      : dates.some(day => !remaining.includes(day)) ? '顺延会跨阶段，无法整组应用'
      : dates.some(day => !free.includes(day)) || dates.length !== keep.length ? '本阶段空位不足或与保留项冲突' : '';
    if (!blocked) {
      for (const row of rows) {
        const index = keep.indexOf(row);
        if (index < 0) changes.push({ op:'skip', slotId:row.slotId, revision:row.revision });
        else if (dates[index] !== row.plannedOn) changes.push(move(row, dates[index]));
      }
    }
    const issue = blocked || (changes.length > 100 ? '超过单次 100 条上限，无法整组应用' : !changes.length ? '与现有安排相同' : '');
    return { name, hint, issue, dates, changes, skipped: rows.length - keep.length };
  }

  function spread(keep: Row[], available = free) {
    if (keep.length > available.length) return [];
    return keep.map((_, i) => available[Math.round(i * (available.length - 1) / Math.max(1, keep.length - 1))]);
  }

  if (!late) {
    const options = [2, 1, 4].map(n => {
      const capacity = Math.max(1, Math.round(remaining.length * n / 7));
      const ranked = [...rows.filter(r => !repeats.includes(r)), ...repeats].slice(0, capacity);
      const end = Math.min(remaining.length, Math.round((capacity - 1) * 7 / n) + 1);
      const preferred = free.filter(day => remaining.indexOf(day) < end);
      const targets = spread(ranked, preferred.length >= ranked.length ? preferred : free);
      const dates = weeklyDates(days[0], n, fixed.map(r => r.plannedOn), free, targets);
      // With no space, keep the existing whole-group refusal instead of skipping every topic.
      const selected = dates.length ? ranked.slice(0, dates.length) : ranked;
      const keep = rows.filter(r => selected.includes(r));
      return proposal('每周 ' + n + ' 条', n === 4 ? '早点看结果，留给每条的时间更少。' : '优先保留不同方向，条数少时结论可能推迟。',
        keep, dates);
    });
    return { late, omitted, options };
  }
  const cut = repeats.slice(0, Math.min(2, rows.length - 1));
  const keep = rows.filter(r => !cut.includes(r));
  const gap = first - days.indexOf(rows[0].plannedOn);
  const options = [
    proposal('减少重复方向', '推荐 · 最多减两条，其他选题均匀排到阶段末。', keep, spread(keep)),
    proposal('一条不减', '仍在本阶段做完，接下来的安排会紧一些。', rows, spread(rows)),
    proposal('整体顺延', '保留原间隔，全部往后挪 ' + gap + ' 天。', rows, rows.map(r => addDays(r.plannedOn, gap))),
  ];
  return { late, omitted, options };
}

export function MonthReplan({ base, preview }: {
  base: PlanCalendar; preview: (changes: PlanChange[], omitted: string[], name: string) => void;
}) {
  const { late, options, omitted } = monthOptions(base);
  return <details className={s.replan}>
    <summary>按剩下的时间重排</summary>
    <p>{late ? '有 ' + late + ' 条逾期。' : ''}从明天起安排，已接手的作品不动。预览后再确认，不改目标。</p>
    <div>{options.map(({ name, hint, skipped, dates, changes, issue }) => <article key={name}>
      <h3>{name}</h3>
      <p>{hint}</p>
      <small>{issue || <>保留 {dates.length} 条 · 跳过 {skipped} 条<br/>{dates.map(monthDay).join('、')}</>}</small>
      <button disabled={!!issue} onClick={() => preview(changes, omitted, name)}>预览{name}</button>
    </article>)}</div>
    {!!omitted.length && <details><summary>保持原样的 {omitted.length} 条</summary>
      {omitted.map((item,i) => <p key={i}>{item}</p>)}</details>}
  </details>;
}
