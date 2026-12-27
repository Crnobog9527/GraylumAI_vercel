/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useRef, useState } from 'react';
import { ArrowRight, Check } from 'lucide-react';
import { coachFacts, lessonGrade, stageDay, type CoachFacts } from '@repo/api/src/shared/growth';
import { trpc } from '@/trpc/client';
import { MonthGrid } from '../positioning/month-grid';
import month from '../positioning/month-grid.module.css';
import { planSlots } from '../delivery/plan';
import { MonthTotals } from '../goals-page';
import { phases, type LoopPageProps } from '../loop-page';
import { PlatformCards } from '../platform-cards';
import { WeekRail, weekAgenda } from '../week-rail';
import workspace from '../workspace-v3.module.css';
import { fresh, Positioning } from './positioning';
import { GoalProgress } from './progress';
import s from './goals.module.css';

function ThisWeek({ page, coach }: { page: LoopPageProps; coach: CoachFacts }) {
  const { open, facts } = page;
  const dialog = useRef<HTMLDialogElement>(null);
  const { days } = weekAgenda(page);
  const week = days.flatMap(day => day.items);
  const sent = week.filter(slot => slot.published).length;
  const next = week.find(slot => !slot.published && !slot.simulated);
  const focus = coach.tries.find(row => week.some(slot => row.targetSlotId === slot.id ||
    (slot.workItemId && row.targetWorkItemId === slot.workItemId)));
  return <aside className={s.tasks}>
    <section className={s.week}>
      <header>
        <h3>{week.length ? '这周做这 ' + week.length + ' 条' : '这周还没排作品'}</h3>
        <button className={s.link} onClick={() => dialog.current?.showModal()}>看整个月</button>
        {facts.stage && <dialog className={month.dialog} ref={dialog} aria-label="四周计划">
          <header>四周计划<button type="button" onClick={() => dialog.current?.close()}>关闭</button></header>
          <MonthGrid startsOn={facts.stage.startsOn} slots={planSlots(facts, page.view.platform)} />
        </dialog>}
      </header>
      <div className={s.slots}>{week.map(slot => {
        const done = slot.published || slot.simulated;
        return <button key={slot.id} data-today={slot.plannedOn === facts.today}
          onClick={() => open(done ? 'review' : slot.workItemId ? 'works' : 'topics', slot.id)}>
          <small>{slot.plannedOn === facts.today ? '今天' : slot.plannedOn.slice(5).replace('-', '/')}</small>
          <b>{done ? <><Check size={13} />{slot.published ? '已发布' : '已模拟'}</> : slot.workItemId ? '创作中' : '定选题'}</b>
          <span>{slot.title || slot.direction || '待复盘后确定方向'}</span>
        </button>;
      })}</div>
      {week.length > 0 && <p>已登记发布 {sent} / {week.length} 条{week.some(slot => slot.simulated) ? '，模拟发布不计入实绩。' : ''}</p>}
    </section>
    <section>
      <h3>要拿到这个数，这一段做这几件</h3>
      {focus && <p className={s.focus}>复盘定的重点 · {focus.change}</p>}
      <ul>
        <li>按计划试不同方向，先把每一条的开头写清楚。</li>
        <li>发布后看平台数据，下一条只改一处。</li>
      </ul>
      {next ? <button className={s.primary} onClick={() => open(next.workItemId ? 'works' : 'topics', next.id)}>
        {next.workItemId ? '接着做这条' : '去定选题'}<ArrowRight size={14} /></button> :
        <button className={s.primary} onClick={() => open(week.length ? 'review' : 'topics', week[0]?.id)}>
          {week.length ? '看复盘' : '去挑选题'}<ArrowRight size={14} /></button>}
    </section>
  </aside>;
}

// A partial read gives a lower bound only. Never round a nearly-met goal up to 100%.
function progressPercent(goals: NonNullable<CoachFacts['goal']>['platforms']) {
  const first = goals[0];
  if (!first || goals.some(goal => goal.state === 'unknown')) return null;
  if (goals.length === 1) return first.value === null ? null : Math.floor(100 * first.value / first.target);
  return Math.floor(100 * goals.filter(goal => goal.state === 'met').length / goals.length);
}

function Coach({ page }: { page: LoopPageProps }) {
  const { facts, view: { platform } } = page;
  const coach = coachFacts(facts, platform);
  const stage = coach.stage;
  const current = Math.min(stage?.number ?? 0, phases.length - 1);
  const startedWithoutPlan = useRef(!facts.stage?.planRevision);
  const [focus, setFocus] = useState<number | null>(null);
  const selected = focus ?? current;
  const goals = coach.goal?.platforms.filter(row => platform === 'all' || row.platform === platform) ?? [];
  const day = stage && stageDay(stage.startsOn, facts.today);
  const planned = !!facts.stage?.planRevision;
  const verified = facts.lessons.filter(row => lessonGrade(row) === 'usable' &&
    (platform === 'all' || !row.platform || row.platform === platform)).length;
  const progress = progressPercent(goals);
  const chapter = phases[selected]!;
  const message = !stage ? '从当前账号的定位出发，定下前四周的目标。' :
    !planned ? '目标已经确认。再看看第一条选题和每周的安排。' :
    !goals.length ? '这个平台还没有目标。' : !stage.week ? '在排期里查看这一段的全部作品。' :
    coach.plan.late ? '有作品过了计划日。先看看排期，再决定接着做哪一条。' :
    coach.plan.slots.length ? '先把计划里的选题做成作品，发出去再看下一条怎么改。' : '打开复盘，看看下一条可以改哪里。';
  const revealPlan = (node: HTMLElement | null) => {
    if (!node || !planned || !startedWithoutPlan.current) return;
    startedWithoutPlan.current = false;
    node.focus({ preventScroll: true });
    node.scrollIntoView({ block: 'start' });
  };
  return <section className={s.coach} aria-label="AI 教练" ref={revealPlan} tabIndex={-1}>
    <header className={s.hero}>
      <span className={s.avatar}><img src="/graylum-logo.png" width="26" height="26" alt="" /></span>
      <div><h2>AI 教练 {day !== null && stage?.week && <small>第 {day} 天</small>}</h2><p>{message}</p></div>
      {stage && <dl>
        <div><dt>已登记发布</dt>
          <dd>{coach.published.works ? (coach.published.atLeast ? '≥ ' : '') + coach.published.works + ' 条' : '暂无记录'}</dd>
        </div>
        <div><dt>验证过的做法</dt><dd>{verified ? verified + ' 条' : '暂无记录'}</dd></div>
      </dl>}
    </header>
    <ol className={s.map} aria-label="阶段路线">
      {phases.map(([when, title], index) => {
        const percent = index < current ? 100 : index === current ? progress : null;
        return <li key={title}>
          <button aria-current={index === current ? 'step' : undefined} aria-pressed={selected === index}
            onClick={() => setFocus(index === current ? null : index)}>
            <small>{when}{index === current && ' · 现在'}</small>
            <b>{title}</b>
            <span className={s.track}><i style={{ width: Math.min(100, percent ?? 0) + '%' }} /></span>
            <span>{index === 0 && current > 0 ? '已定稿' : index === current && percent !== null ?
              goals.length === 1 ? percent + '%' : '达标 ' + percent + '%' : index > current ? '未开始' : index === current ? '进行中' : '已结束'}</span>
          </button>
        </li>;
      })}
    </ol>
    {selected !== current && <button className={s.link} onClick={() => setFocus(null)}>返回当前阶段</button>}
    {selected === 0 || (selected === current && !planned) ? (page.readOnly ? <p>订阅后可继续制定计划。</p> : <Positioning facts={facts} />) :
      <div className={s.columns}>
        <section className={s.chapter}>
          <div>
            <small>{chapter[0]}{selected === current && stage && ' · ' + stage.startsOn + ' 至 ' + stage.endsOn + ' · ' + stage.timeZone}</small>
            <h3>{chapter[1]}</h3>
            <p>{chapter[2]}</p>
          </div>
          {selected === current && goals.map(goal => <GoalProgress key={goal.platform} goal={goal} facts={facts} />)}
          {selected === current && !goals.length && <p>这个平台还没有目标。</p>}
        </section>
        {selected === current && !!goals.length && <ThisWeek page={page} coach={coach} />}
      </div>}
  </section>;
}

export function GoalCanvas(props: LoopPageProps) {
  const { facts, view: { brand, platform } } = props;
  const membership = trpc.user.getEntitlements.useQuery(undefined, fresh);
  if (facts.businessId !== brand.id) return null;
  const paid = !membership.isError && membership.isFetchedAfterMount && ['pro', 'gold'].includes(membership.data?.level ?? '');
  return <>
    <div className={workspace.compactOnly}>
      {paid && <WeekRail {...props} />}
      <PlatformCards brand={brand} asOf={brand.asOf} scope={platform} onPick={props.onPick} />
    </div>
    {membership.isError ? <p role="alert">暂时无法核对会员资格。
      <button className={s.link} onClick={() => void membership.refetch()}>重试</button></p> :
      !membership.isFetchedAfterMount ? <p role="status">正在核对会员资格…</p> :
        paid || facts.stage ? <Coach key={brand.id} page={{ ...props, readOnly: !paid || props.readOnly }} /> : <p>订阅后可查看带练目标和计划。</p>}
    <MonthTotals brand={brand} asOf={brand.asOf} scope={platform} />
  </>;
}
