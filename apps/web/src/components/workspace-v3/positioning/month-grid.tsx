/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { addDays, type GrowthPlatform } from '@repo/api/src/shared/growth';
import { PLATFORMS } from '../platforms';
import s from './month-grid.module.css';

type PlanRow = { plannedOn: string; title: string | null; direction: string | null; platforms: GrowthPlatform[] };
export function directionColor(name: string | null, directions: string[]) {
  if (!name) return '#8c8c8c';
  const index = directions.indexOf(name);
  return ['#147b70', '#a05b21', '#7557ae', '#2d68a1', '#ad516d'][index % 5] ?? '#8c8c8c';
}

const focus = ['试不同的内容方向', '再试一次，看看能否重复', '多做有回应的方向', '验证能否稳定复现'];
export function MonthGrid({ startsOn, slots }: { startsOn: string; slots: PlanRow[] }) {
  const directions = [...new Set(slots.flatMap(slot => slot.direction ? [slot.direction] : []))];
  return <div className={s.month}>
    <div className={s.grid}>{focus.map((purpose, i) => {
      const start = addDays(startsOn, i * 7);
      const end = addDays(start, 6);
      const rows = slots.filter(slot => slot.plannedOn >= start && slot.plannedOn <= end);
      return <section className={s.week} key={start}>
        <header><b>第 {i + 1} 周</b><time>{start.slice(5)} – {end.slice(5)}</time></header>
        <h4>{purpose}</h4>
        <ol>{rows.map((slot, n) => <li key={n} style={{ borderInlineStartColor: directionColor(slot.direction, directions) }}>
          <small>{slot.plannedOn.slice(5)} · {slot.platforms.map(p => PLATFORMS[p].name).join('、')}</small>
          <strong>{slot.title || slot.direction || '等前两周的数据定方向'}</strong>
          {slot.direction && <span>方向 · {slot.direction}</span>}
          <span>{slot.direction ? i === 0 ? '试一试 · 这个方向能否吸引人' : '试一试 · 换个例子能否再有回应' : '试验点待定'}</span>
        </li>)}</ol>
        {!rows.length && <small>这周没有安排</small>}
      </section>;
    })}</div>
    <p><b>怎样算有结论</b>　在同一平台比较同一方向的几条作品。反复有回应再加做，只有一条表现好就再试一次。模拟发布不计入结果。</p>
  </div>;
}
