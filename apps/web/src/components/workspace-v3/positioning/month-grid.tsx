/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { suggestedQuestion, type PlanTopic } from '@repo/api/src/shared/firstPlanDates';
import type { ReactNode } from 'react';
import { addDays, type GrowthPlatform } from '@repo/api/src/shared/growth';
import { displayDate } from '../display-date';
import { PLATFORMS } from '../platforms';
import { experiments } from './cadence';
import s from './month-grid.module.css';

export type PlanRow = { plannedOn: string; title: string | null; direction: string | null; platforms: GrowthPlatform[] };
const colors = [
  { plan: '#fcf9f1', done: '#faf6eb', text: '#665020', border: '#cdb274', dialogBorder: '#f6eedb' },
  { plan: '#fcf6f2', done: '#fbf2ec', text: '#7a4a30', border: '#d6a283', dialogBorder: '#f8e8dd' },
  { plan: '#fcf5f6', done: '#faf1f2', text: '#7a4350', border: '#cc949f', dialogBorder: '#f6e5e7' },
  { plan: '#f7f6fa', done: '#f4f2f8', text: '#574a7a', border: '#a79bca', dialogBorder: '#ebe7f3' },
];
const undecided = { plan: '#f9f8f7', done: '#f6f5f3', text: '#55524c', border: '#b5b1a8', dialogBorder: '#eeedea' };

export function directionColor(name: string | null, directions: readonly string[]) {
  const index = name ? directions.indexOf(name) : -1;
  return colors[index] ?? undecided;
}

function planDirections(slots: PlanRow[]) {
  return [...new Set(slots.flatMap(slot => slot.direction ? [slot.direction] : []))];
}

export function planIntro(slots: PlanRow[]) {
  return (planDirections(slots).length === 1 ? '前两周试选题' : '前两周试方向') + '，第 3 周试开头，第 4 周试节奏。';
}

export function MonthGrid<T extends PlanRow>({ startsOn, slots, compact, directionCount, topics, action }: {
  topics?: readonly PlanTopic[];
  startsOn: string; slots: T[]; compact?: boolean; directionCount?: number; action?: (slot: T) => ReactNode;
}) {
  const ordered = [...slots].sort((a, b) => a.plannedOn.localeCompare(b.plannedOn));
  const directions = planDirections(ordered);
  const single = (directionCount ?? directions.length) === 1;
  const info = experiments(startsOn, ordered, single);
  const pending = info.extended ? (single ? '等前面的数据定选题' : '等前面的数据定方向') : single ? '等前两周的数据定选题' : '等前两周的数据定方向';
  const onlyX = slots.length > 0 && slots.every(slot => slot.platforms.length === 1 && slot.platforms[0] === 'x');
  const focus = [
    single ? '试选题：方向不变，每条换一个例子' : '试方向：每条换一个方向，其他都不变',
    single ? '试选题：继续换例子，苗头好的再发一条' : '试方向：没发过的补上，苗头好的再发一条',
    single ? '试开头：只在苗头好的选题里，换第一句' : '试开头：只在靠前的两个方向里，换第一句',
    onlyX ? '试节奏：只换段落长短' : '试节奏：只换前 10 秒的画面节奏',
  ];
  return <div className={s.month} data-compact={compact}>
    <div className={s.grid}>{focus.map((_purpose, i) => {
      const start = addDays(startsOn, i * 7);
      const end = addDays(start, 6);
      const rows = ordered.filter(slot => slot.plannedOn >= start && slot.plannedOn <= end);
      return <section className={s.week} key={start}>
        <header><b>第 {i + 1} 周</b><time>{displayDate(start).split(' ')[0]} – {displayDate(end).split(' ')[0]}</time></header>
        <h4>{info.heading(i, focus)}</h4>
        <ol>{rows.map((slot, n) => {
          const color = directionColor(slot.direction, directions);
          const source = topics?.find(t => t.title === slot.title);
          const suggestion = !action && slot.title && slot.direction && !source && suggestedQuestion(slot.title, slot.direction);
          const assigned = source && !source.pillar && !single && slot.direction;
          const borderColor = compact ? color.dialogBorder : color.border;
          return <li key={n} style={{ color: color.text, background: color.plan, borderColor }}>
            <small>{displayDate(slot.plannedOn)} · {slot.platforms.map(p => PLATFORMS[p].name).join('、')}</small>
            {compact ? <>
              {slot.direction && <span title={slot.direction}>方向 · {slot.direction}</span>}
              {slot.title && <strong title={slot.title}>{slot.title}</strong>}
              {!slot.direction && !slot.title && <strong>{pending}</strong>}
            </> : <>
            <strong>{slot.title && slot.title !== slot.direction ? slot.title : (slot.direction ? '方向 · ' + slot.direction : pending)}</strong>
            {slot.title && slot.direction && slot.title !== slot.direction && <span>方向 · {slot.direction}</span>}
            <span>{slot.direction ? i === 0 || ordered.find(r => r.direction === slot.direction) === slot
              ? '试一试 · 这个方向能否吸引人' : '试一试 · 换个例子能否再有回应' : '试验点待定'}</span>
            {action?.(slot)}
            </>}
            {suggestion && <small>按方向补题</small>}
            {assigned && <small>报告未标方向，按顺序安排</small>}
          </li>;
        })}</ol>
        {!rows.length && <small>这周没有安排</small>}
      </section>;
    })}</div>
    <p><b>怎样算有结论</b>　同一平台上，同一件事做过 3 条、又有 5 条没这样做的可比，才算数。1–2 条只当观察。模拟发布不计入结果。</p>
  </div>;
}
