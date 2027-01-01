/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useContext } from 'react';
import { DayContext, dayAction, dayScope, openDayTask } from './goal-canvas/today';
import { monthDay, displayDate } from './display-date';
import { Check, ChevronRight, PencilLine } from 'lucide-react';
import { addDays, assertWeeks, goalGap, goalProgress, platformActual, PLATFORM_METRIC, stageDay, STAGE_DAYS } from '@repo/api/src/shared/growth';
import { deliveryRows, planSlots, priorityRow, slotName } from './delivery/plan';
import { phases, type LoopPageProps } from './loop-page';
import { PLATFORMS } from './platforms';
import { formatNumber } from './summary-totals';
import { DraftWindow } from './schedule/calendar';
import s from './week-rail.module.css';

type Input = Pick<LoopPageProps, 'facts' | 'view'>;

export function weekRows(facts: Input['facts'], scope: Input['view']['platform']) {
  return planSlots(facts, scope).map(slot => {
    const deliveries = deliveryRows(facts, slot, scope);
    // A confirmed practice schedule still opens the calendar, but cannot hide a live post.
    const done = deliveries.length > 0 && deliveries.every(row =>
      row.receipt?.state === 'published' || (row.status === '模拟已排' && row.hasLive));
    const simulated = done && deliveries.some(row => row.status === '模拟成功');
    const status = priorityRow(deliveries)?.status;
    const issue = status === '结果待核' || status === '上次没成功' ? status : null;
    return { ...slot, issue, scheduled: status === '模拟已排', published: done && !simulated, simulated, done, platforms: deliveries.map(row => row.platform) };
  });
}

export function weekAgenda({ facts, view }: Input) {
  const { stage, today } = facts;
  const elapsed = stage ? stageDay(stage.startsOn, today) - 1 : 0;
  const start = stage ? addDays(stage.startsOn, 7 * Math.floor(elapsed / 7)) : today;
  const rows = weekRows(facts, view.platform);
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(start, i);
    return { date, items: rows.filter(slot => slot.plannedOn === date) };
  });
  const unfinished = rows.filter(slot => slot.plannedOn < today && !slot.done);
  const overdue = unfinished.filter(slot => !slot.issue && !slot.scheduled);
  const scheduled = rows.filter(slot => slot.plannedOn === today);
  const due = [...unfinished, ...scheduled];
  const actionable = (slot: typeof rows[number]) => !slot.done && !slot.scheduled;
  const upcoming = rows.find(slot => slot.plannedOn > today && actionable(slot));
  if (upcoming && !due.some(actionable)) due.push(upcoming);
  const current = due.slice(0, 3);
  if (scheduled.length && unfinished.length >= 3) current[2] = scheduled[0];
  // Simulations can wait indefinitely. Keep an actionable item visible even when all three rows are occupied.
  const waiting = current.findIndex(slot => slot.scheduled);
  if (waiting >= 0 && !current.some(actionable)) {
    const task = due.find(actionable);
    if (task) current[waiting] = task;
  }
  return { days, elapsed, overdue, current, next: current.find(actionable), currentDone: due.filter(slot => slot.done).length, currentTotal: due.length };
}

function stageResults({ facts, view }: Input) {
  const { stage, today } = facts;
  if (!stage) return null;
  const goals = facts.goals.filter(g => view.platform === 'all' || g.platform === view.platform).map(({ platform, weeks }) => {
    assertWeeks(weeks);
    return { platform, weeks };
  }).filter(goal => goal.weeks.some(Boolean));
  const actuals = goals.map(goal => platformActual(facts, goal.platform, stage.startsOn, addDays(stage.startsOn, STAGE_DAYS - 1)));
  const progress = goalProgress(goals, actuals);
  const metrics = progress.metrics.map(({ metric, value, target, ratio }) => {
    const unit = metric === 'views' ? '播放' : '展示';
    if (value === null || actuals.some(row => PLATFORM_METRIC[row.platform] === metric && !row.complete)) {
      return { unit, value: null, target, ratio: null, gap: null };
    }
    const due = goals.filter(g => PLATFORM_METRIC[g.platform] === metric).reduce((sum, goal) => sum + goalGap({
      startsOn: stage.startsOn, today, weeks: goal.weeks, complete: true, posts: [],
      slots: facts.slots.filter(slot => slot.state !== 'removed' && slot.platforms.includes(goal.platform)).map(slot => slot.plannedOn),
    }).dueValue, 0);
    return { unit, value, target, ratio, gap: value - due };
  });
  // A stage needs both goals. Do not add views to impressions or use a surplus to fill a different goal.
  const ratio = metrics.length ? Math.min(...metrics.map(row => row.ratio ?? 0)) : 0;
  return { metrics, ratio, met: progress.met, total: progress.total };
}

const gapLabel = (gap: number) => gap ? '比计划' + (gap > 0 ? '多 ' : '少 ') + formatNumber(Math.abs(gap)) : '与计划持平';
const timing = (date: string, today: string) => date < today ? monthDay(date) + '应发'
  : date === today ? '今天发' : date === addDays(today, 1) ? '明天发' : monthDay(date) + '发';

export function WeekRail(props: LoopPageProps) {
  const daily = useContext(DayContext);
  const { facts: { stage, today }, open } = props;
  const { days, elapsed, current, next, overdue, currentDone, currentTotal } = weekAgenda(props);
  const week = days.flatMap(day => day.items);
  const simulations = week.filter(slot => slot.simulated).length;
  const phase = Math.min(stage?.number ?? 0, phases.length - 1);
  const progress = stageResults(props);
  return <div className={s.panel}>
    <button type="button" className={s.stage} onClick={() => open('goals')}>
      <small>{stage && elapsed >= 0 && `第 ${elapsed + 1} 天 · `}第 {phase + 1} / 6 段</small>
      <b>{phases[phase]?.[1]} <ChevronRight size={14} /></b>
      <span className={s.phases}>{phases.map(([, title], i) =>
        <i key={title} title={title} aria-current={i === phase ? 'step' : undefined}>
          <span style={{ width: (i === phase ? 100 * (progress?.ratio ?? 0) : i < phase ? 100 : 0) + '%' }} />
        </i>)}</span>
      {progress?.metrics.map(({ unit, value, target, gap }) => <span className={s.metric} key={unit}>
        {value === null ? <small>暂无数据</small> : <strong>{formatNumber(value)}</strong>}
        <small>/ {formatNumber(target)} {unit}</small>
        {gap !== null && <small data-behind={gap < 0}>{gapLabel(gap)}</small>}
      </span>)}
      {progress && progress.total > 1 && <small>{progress.met} / {progress.total} 个平台达标</small>}
    </button>
    {daily ? <DayRail page={props} model={daily} /> : <section aria-label="今天的安排">
      <header><b>今天</b><small>{currentDone} / {currentTotal}</small></header>
      {overdue.length > 0 && <button type="button" className={s.overdue}
        onClick={() => open('schedule', null, undefined, overdue[0].plannedOn)}>有 {overdue.length} 条过了计划日</button>}
      {!stage ? <button type="button" onClick={() => open('goals')}>从账号定位开始</button> :
        !current.length ? <p>今天没有必须做的。<button type="button" onClick={() => open('topics')}>去挑选题</button></p> :
          current.map(slot => <button type="button" key={slot.id} data-next={slot === next} className={s.task}
            onClick={() => open(slot.issue || slot.scheduled ? 'schedule' : slot.done ? 'review' : slot.workItemId ? 'works' : 'topics', slot.id)}>
            <i data-state={slot.published ? 'published' : slot.simulated ? 'simulated' : 'planned'}>{slot.done && <Check size={12} />}</i>
            <span><b>{slotName(slot)}</b>
              <small data-issue={!!slot.issue}>{slot.platforms.map(id => PLATFORMS[id].name).join('、')} · {
                slot.issue ?? (slot.published && slot.scheduled ? '已发布，另有模拟排期' : slot.scheduled ? '模拟已排' :
                  slot.published ? '已发布' : slot.simulated ? '已模拟' : timing(slot.plannedOn, today))}</small>
              {slot.issue ? <strong data-issue="true">{slot.issue === '结果待核' ? '去核对' : '去处理'}</strong>
                : slot === next && <strong>{slot.workItemId ? '接着做' : '定选题'}</strong>}
            </span>
          </button>)}
    </section>}
    {stage && <section aria-label="这周的安排">
      <header><b>这周</b><small>发了 {week.filter(slot => slot.published).length} / {week.length} 条
        {simulations > 0 && ` · 已模拟 ${simulations} 条`}</small></header>
      <DraftWindow ready={props.facts.calendarReady === true} businessId={props.facts.businessId}
        days={days.map(d => d.date)} scope={props.view.platform}>{drafts =>
      <div className={s.days}>{days.map(({ date, items }) => {
        const done = items.length > 0 && items.every(slot => slot.done);
        const state = !items.length ? 'empty' : !done ? 'planned' : items.some(slot => slot.simulated) ? 'simulated' : 'published';
        const events = drafts.filter(d => d.day === date);
        const count = events.length;
        const simulations = events.filter(e => e.status).length;
        const plan = state === 'empty' ? '没有安排' : state === 'published' ? '已发布' : state === 'simulated' ? '已模拟' : items.length + ' 条安排';
        const status = [items.length || !count ? plan : '', count > simulations && (count - simulations) + ' 份草案',
          simulations > 0 && simulations + ' 条模拟排期'].filter(Boolean).join(' · ');
        return <button key={date} type="button" aria-label={displayDate(date) + ' · ' + status} title={monthDay(date) + status}
          aria-current={date === today ? 'date' : undefined}
          onClick={() => open('schedule', items.length === 1 ? items[0].id : null, undefined, date)}>
          <small>{'日一二三四五六'[new Date(date).getUTCDay()]}</small>
          <i data-state={count && !items.length ? 'planned' : state}>
            {done ? <Check size={13} /> : items.length > 1 ? items.length : count ? <PencilLine size={12} /> : ''}
          </i>
        </button>;
      })}</div>}</DraftWindow>
    </section>}
  </div>;
}

function DayRail({ page, model }: { page: LoopPageProps; model: NonNullable<React.ContextType<typeof DayContext>> }) {
  const { data, busy, stale, pending, message } = model;
  const scope = page.view.platform;
  const { rows, real, done, sims } = dayScope(data, scope);
  return <section aria-label="今天的安排" aria-busy={busy}>
    <header><b>今天 · {scope === 'all' ? '全部平台' : PLATFORMS[scope].name}</b>
      {data && <small>{done} / {real.length}</small>}</header>
    {message && <p>{message}</p>}
    {busy && !data && <p>读取中…</p>}
    {data && !rows.length && <p>今天没有待办。</p>}
    {sims.length > 0 && <p>模拟已完成 {sims.filter(t => t.status === 'done').length} / {sims.length}</p>}
    {rows.slice(0, 3).map(item => {
      const issue = item.status === 'failed' ? '发布失败' : item.status === 'paused' ? '改版暂停' : null;
      const finished = item.status === 'done';
      return <button type="button" key={item.taskKey} className={s.task} disabled={busy || stale || pending}
        onClick={() => openDayTask(page, item)}>
        <i data-state={finished ? item.simulated ? 'simulated' : 'published' : 'planned'}>{finished && <Check size={12} />}</i>
        <span><b>{item.label || dayAction[item.node]}</b>
          <small data-issue={!!issue}>{item.simulated && '模拟 · '}{item.platforms.map(p => PLATFORMS[p].name).join('、')} · {
            issue ?? (dayAction[item.node] + ' · ' + (finished ? '已完成' : item.manual || item.auto))}</small>
        </span>
      </button>;
    })}
    <button type="button" onClick={() => page.open('goals')}>查看今日任务</button>
  </section>;
}
