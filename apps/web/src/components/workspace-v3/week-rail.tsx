/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { Check, ChevronRight } from 'lucide-react';
import { addDays, stageDay } from '@repo/api/src/shared/growth';
import { phases, type LoopPageProps } from './loop-page';
import s from './week-rail.module.css';

export function weekAgenda({ facts, view }: Pick<LoopPageProps, 'facts' | 'view'>) {
  const { stage, today, slots, publications } = facts;
  const scope = view.platform;
  const elapsed = stage ? stageDay(stage.startsOn, today) - 1 : 0;
  const start = stage ? addDays(stage.startsOn, 7 * Math.floor(elapsed / 7)) : today;
  const rows = slots.filter(slot => (slot.state === 'open' || slot.state === 'taken') &&
    (scope === 'all' || slot.platforms.includes(scope))).map(slot => {
    const sent = publications.filter(p => p.workItemId === slot.workItemId && p.state === 'published'
      && slot.platforms.includes(p.platform) && (scope === 'all' || scope === p.platform));
    return { ...slot, published: sent.some(p => !p.simulated), simulated: sent.some(p => p.simulated) };
  });
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(start, i);
    return { date, items: rows.filter(slot => slot.plannedOn === date) };
  });
  const current = rows.filter(slot => slot.plannedOn === today);
  const upcoming = rows.find(slot => slot.plannedOn > today && !slot.published && !slot.simulated);
  return { days, elapsed, current: current.length || !upcoming ? current : [upcoming] };
}

export function WeekRail(props: LoopPageProps) {
  const { facts: { stage, today }, open } = props;
  const { days, elapsed, current } = weekAgenda(props);
  const week = days.flatMap(day => day.items);
  const phase = Math.min(stage?.number ?? 0, phases.length - 1);
  const next = current.find(slot => !slot.published && !slot.simulated);
  return <div className={s.panel}>
    <button type="button" className={s.stage} onClick={() => open('goals')}>
      <small>{stage && elapsed >= 0 && `第 ${elapsed + 1} 天 · `}第 {phase + 1} / 6 段</small>
      <b>{phases[phase]?.[1]} <ChevronRight size={14} /></b>
      <span>{phases.map(([, title], i) => <i key={title} title={title} data-active={i <= phase} />)}</span>
    </button>
    <section aria-label="今天的安排">
      <header><b>今天</b><small>{today.slice(5).replace('-', '/')}</small></header>
      {!stage ? <button type="button" onClick={() => open('goals')}>从账号定位开始</button> :
        !current.length ? <p>今天没有必须做的。<button type="button" onClick={() => open('topics')}>去挑选题</button></p> :
          current.map(slot => {
            const done = slot.published || slot.simulated;
            return <button type="button" key={slot.id} data-next={slot === next} className={s.task}
              onClick={() => open(done ? 'review' : slot.workItemId ? 'works' : 'topics', slot.id)}>
              <i>{done && <Check size={12} />}</i>
              <span>{slot.plannedOn !== today && <small>准备 {slot.plannedOn.slice(5).replace('-', '/')} 的作品</small>}{slot.title || slot.direction || '待定选题'}
                {done ? <small>{slot.published ? '已发布' : '已模拟发布'}</small> :
                  slot === next && <strong>{slot.workItemId ? '接着做' : '定选题'}</strong>}</span>
            </button>;
          })}
    </section>
    {stage && <section aria-label="这周的安排">
      <header><b>这周</b><small>发了 {week.filter(slot => slot.published).length} / {week.length} 条</small></header>
      <div className={s.days}>{days.map(({ date, items }) => {
        const sent = items.length > 0 && items.every(slot => slot.published);
        return <button key={date} type="button" aria-label={`${date} · ${items.length} 条安排`}
          aria-current={date === today ? 'date' : undefined} onClick={() => open('schedule', items.length === 1 ? items[0].id : null)}>
          <small>{'日一二三四五六'[new Date(date).getUTCDay()]}</small>
          <i data-planned={items.length > 0}>{sent ? <Check size={13} /> : items.length > 1 ? items.length : ''}</i>
        </button>;
      })}</div>
    </section>}
  </div>;
}
