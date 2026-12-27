/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { addDays, type GrowthPlatform } from '@repo/api/src/shared/growth';
import { displayDate } from '../display-date';
import { PLATFORMS } from '../platforms';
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

const focus = ['试不同的内容方向', '再试一次，看看能否重复', '多做有回应的方向', '验证能否稳定复现'];
export function MonthGrid({ startsOn, slots, compact }: { startsOn: string; slots: PlanRow[]; compact?: boolean }) {
  const ordered = [...slots].sort((a, b) => a.plannedOn.localeCompare(b.plannedOn));
  const directions = [...new Set(ordered.flatMap(slot => slot.direction ? [slot.direction] : []))];
  return <div className={s.month} data-compact={compact}>
    <div className={s.grid}>{focus.map((purpose, i) => {
      const start = addDays(startsOn, i * 7);
      const end = addDays(start, 6);
      const rows = ordered.filter(slot => slot.plannedOn >= start && slot.plannedOn <= end);
      return <section className={s.week} key={start}>
        <header><b>第 {i + 1} 周</b><time>{displayDate(start).split(' ')[0]} – {displayDate(end).split(' ')[0]}</time></header>
        <h4>{purpose}</h4>
        <ol>{rows.map((slot, n) => {
          const color = directionColor(slot.direction, directions);
          const borderColor = compact ? color.dialogBorder : color.border;
          return <li key={n} style={{ color: color.text, background: color.plan, borderColor }}>
            <small>{displayDate(slot.plannedOn)} · {slot.platforms.map(p => PLATFORMS[p].name).join('、')}</small>
            {compact ? <>
              {slot.direction && <span title={slot.direction}>方向 · {slot.direction}</span>}
              {slot.title && <strong title={slot.title}>{slot.title}</strong>}
              {!slot.direction && !slot.title && <strong>等前两周的数据定方向</strong>}
            </> : <>
            <strong>{slot.title && slot.title !== slot.direction ? slot.title : (slot.direction ? '方向 · ' + slot.direction : '等前两周的数据定方向')}</strong>
            {slot.title && slot.direction && slot.title !== slot.direction && <span>方向 · {slot.direction}</span>}
            <span>{slot.direction ? i === 0 ? '试一试 · 这个方向能否吸引人' : '试一试 · 换个例子能否再有回应' : '试验点待定'}</span>
            </>}
          </li>;
        })}</ol>
        {!rows.length && <small>这周没有安排</small>}
      </section>;
    })}</div>
    <p><b>怎样算有结论</b>　在同一平台比较同一方向的几条作品。反复有回应再加做，只有一条表现好就再试一次。模拟发布不计入结果。</p>
  </div>;
}
