/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {
  addDays, assertWeeks, goalGap, goalProgress, platformActual, stageWeek, type GrowthSummary, type PlatformProgress,
} from '@repo/api/src/shared/growth';
import type { PlatformScope } from '../workspace-types';
import { PlatformIcon } from '../platform-icon';
import { PLATFORMS } from '../platforms';
import { Engagement } from './engagement';
import s from './goals.module.css';

const format = (n: number | null) => n === null ? '—' : n.toLocaleString('zh-CN');
const ratio = (a: number, b: number) => Math.min(100, a / b * 100) + '%';
const status = (p: Pick<PlatformProgress,'missing' | 'value'>) => p.missing === 0 ? '已达标' :
  p.missing === null ? p.value === null ? '暂无数据' : '数据还没读全' : '还差 ' + format(p.missing) + ' 次';

export function GoalProgress({ facts, scope }: { facts: GrowthSummary; scope: PlatformScope }) {
  const stage = facts.stage;
  if (!stage) return null;
  const targets = facts.goals.filter(g => scope === 'all' || g.platform === scope).map(({ platform, weeks }) => {
    assertWeeks(weeks);
    return { platform, weeks };
  });
  const { startsOn } = stage;
  const today = facts.today;
  const actuals = targets.map(g => platformActual(facts, g.platform, startsOn, addDays(startsOn, 27)));
  const partial = (p: PlatformProgress) => p.value !== null && !actuals.find(a => a.platform === p.platform)?.complete;
  const progress = goalProgress(targets, actuals);
  const week = stageWeek(startsOn, today);
  if (!progress.total) return null;
  return <div className={s.progress}>
    {progress.total > 1 && <b>{progress.total} 个平台，{progress.met} 个达标</b>}
    {progress.metrics.map((group, index) => {
      const rows = progress.platforms.filter(p => p.metric === group.metric);
      const plans = targets.filter(t => rows.some(row => row.platform === t.platform));
      const unit = group.metric === 'views' ? '播放' : '展示';
      const name = rows.length === 1 ? PLATFORMS[rows[0].platform].name : '合计';
      const due = plans.reduce((sum, p) => sum + goalGap({ startsOn, today, weeks: p.weeks,
        slots: facts.slots.filter(slot => slot.state !== 'removed' && slot.platforms.includes(p.platform)).map(slot => slot.plannedOn),
        posts: [], complete: false }).dueValue, 0);
      const weeks = [0, 1, 2, 3].map(i => {
        const from = addDays(startsOn, i * 7);
        const actuals = plans.map(p => platformActual(facts, p.platform, from, addDays(from, 6)));
        return {
          target: plans.reduce((sum, p) => sum + p.weeks[i], 0),
          value: from > today || actuals.some(a => a.value === null) ? null : actuals.reduce((sum, a) => sum + (a.value ?? 0), 0),
          complete: actuals.every(a => a.complete),
        };
      });
      const max = Math.max(1, ...weeks.map(row => Math.max(row.target, row.value ?? 0)));
      return <section key={group.metric} aria-label={name + ' 四周' + unit} className={s.progress}>
        <div className={s.total}>
          <small>{name} · 这一段的目标</small>
          <span><strong>{group.value !== null && rows.some(partial) && '≥ '}{format(group.value)}</strong> / {format(group.target)} 次{unit}</span>
          <span data-behind={group.value !== null && !rows.some(partial) && group.value < due}>
            {group.value === null || rows.some(partial) ? status(group) :
            '按计划今天该到 ' + format(due) + (group.value === due ? '，正好赶上计划' :
              (group.value < due ? '，差 ' : '，超出 ') + format(Math.abs(group.value - due)))}</span>
        </div>
        <div className={s.track} title={'按计划到今天应有 ' + format(due) + ' 次' + unit}>
          <i style={{ width: (group.ratio ?? 0) * 100 + '%' }} />
          {weeks.slice(0, 3).map((_, i) => <b key={i} style={{ left: ratio(weeks.slice(0, i + 1).reduce((n, w) => n + w.target, 0), group.target) }} />)}
          <u style={{ left: ratio(due, group.target) }} />
        </div>
        {progress.total > 1 && <ul className={s.platformRows}>
          {rows.map(row => <li key={row.platform}>
            <span><PlatformIcon platform={row.platform} />{PLATFORMS[row.platform].name}</span>
            <span className={s.track}><i style={{ width: row.state === 'unknown' ? '0%' : ratio(row.value ?? 0, row.target) }} /></span>
            <span>{partial(row) && '≥ '}{format(row.value)} / {format(row.target)}</span>
            <small>{status(row)}</small>
          </li>)}
        </ul>}
        {index === 0 && <Engagement goals={progress.platforms} entries={facts.engagement} />}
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
    })}
  </div>;
}
