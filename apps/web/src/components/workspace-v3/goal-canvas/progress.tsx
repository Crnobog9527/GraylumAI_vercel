/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { addDays, platformActual, stageWeek, type CoachFacts, type GrowthSummary } from '@repo/api/src/shared/growth';
import { PLATFORMS } from '../platforms';
import s from './goals.module.css';

type Goal = NonNullable<CoachFacts['goal']>['platforms'][number];

const format = (n: number | null) => n === null ? '—' : n.toLocaleString('zh-CN');

export function GoalProgress({ goal, facts }: { goal: Goal; facts: GrowthSummary }) {
  const stage = facts.stage;
  if (!stage) return null;
  const platform = PLATFORMS[goal.platform];
  const unit = platform.reach === 'views' ? '播放' : '展示';
  const week = stageWeek(stage.startsOn, facts.today);
  const weeks = goal.weeks.map((target, i) => {
    const start = addDays(stage.startsOn, i * 7);
    const actual = platformActual(facts, goal.platform, start, addDays(start, 6));
    return { target, ...actual, value: start > facts.today ? null : actual.value };
  });
  const max = Math.max(1, ...weeks.map(row => Math.max(row.target, row.value ?? 0)));
  return <section aria-label={platform.name + ' 四周' + unit} className={s.progress}>
    <div className={s.total}>
      <small>{platform.name} · 这一段的目标</small>
      <span><strong>{format(goal.value)}</strong> / {format(goal.target)} 次{unit}</span>
      <span>{goal.state === 'met' ? '已达标' : goal.missing === null ?
        (goal.value === null ? '暂无数据' : '数据还没读全') : '还差 ' + format(goal.missing) + ' 次'}</span>
    </div>
    <div className={s.track}><i style={{ width: Math.min(100, (goal.value ?? 0) / goal.target * 100) + '%' }} /></div>
    <ol className={s.chart}>{weeks.map(({ value, target, complete }, i) => (
      <li key={i} aria-current={week === i + 1 ? 'step' : undefined}>
        <div aria-hidden="true">
          {value !== null && <i style={{ height: value / max * 100 + '%' }} />}
          <u style={{ bottom: target / max * 100 + '%' }} />
        </div>
        <b>{value !== null && !complete ? '≥ ' : ''}{format(value)}</b>
        <small>第 {i + 1} 周</small>
        <small>目标 {format(target)}</small>
      </li>
    ))}</ol>
  </section>;
}
