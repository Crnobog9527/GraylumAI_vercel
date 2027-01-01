/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { displayDate, monthDay } from '../display-date';
import { Fragment, useRef, useState, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { coachFacts, lessonGrade, stageDay, type CoachFacts } from '@repo/api/src/shared/growth';
import { trpc } from '@/trpc/client';
import { AccountReads, useGoalReads } from '../account-reads';
import { directionColor } from '../positioning/month-grid';
import { PlanMonth } from './plan-month';
import { planSlots } from '../delivery/plan';
import { MonthTotals } from '../goals-page';
import { phases, type LoopPageProps } from '../loop-page';
import { PlatformCards } from '../platform-cards';
import { WeekRail, weekAgenda } from '../week-rail';
import workspace from '../workspace-v3.module.css';
import { fresh, Positioning } from './positioning';
import { WorkspaceToday } from './today';
import { TaskProgress, updateStreak, planProgress } from './tasks';
import { History } from './history';
import { AdjustGoal } from './adjust-goal';
import { GoalProgress } from './progress';
import s from './goals.module.css';

type Goals = NonNullable<CoachFacts['goal']>['platforms'];
const completed = ['#f6eedb', '#f8e8dd', '#f6e5e7', '#ebe7f3'];
const ahead = [
  ['明确人群和主平台', '确定内容方向', '定下首月目标'],
  ['试几个内容方向', '每周按计划发布', '复盘后再试一条'],
  ['对比各方向的表现', '挑出值得重复的做法', '换例子再试一次'],
  ['选一个固定主题', '定下栏目形式和频率', '连续更新并比较效果'],
  ['建立选题储备', '固定制作和发布时间', '复盘每周的更新节奏'],
  ['选择适合拓展的平台', '按平台调整表达', '分开复盘各平台的表现'],
];

function targetLabel(goals: Goals, week?: number) {
  return (['views', 'impressions'] as const).flatMap(metric => {
    const rows = goals.filter(g => g.metric === metric);
    if (!rows.length) return [];
    const total = rows.reduce((n, g) => n + (week ? g.weeks[week - 1] : g.target), 0);
    const value = rows.some(g => g.value === null) ? '—' : rows.reduce((n, g) => n + (g.value ?? 0), 0).toLocaleString('zh-CN');
    const unit = metric === 'views' ? '播放' : '展示';
    return [(week ? '' : value + ' / ') + total.toLocaleString('zh-CN') + (week || rows.length !== goals.length ? ' 次' + unit : '')];
  }).join('、');
}

function ThisWeek({ page, coach }: { page: LoopPageProps; coach: CoachFacts }) {
  const { open, facts } = page;
  const { days } = weekAgenda(page);
  const week = days.flatMap(day => day.items);
  const sent = week.filter(slot => slot.published).length;
  const partial = coach.published.atLeast && week.some(slot => slot.workItemId && !slot.published);
  const next = week.find(slot => !slot.issue && !slot.workItemId && !slot.published && !slot.simulated);
  const directions = [...new Set(planSlots(facts, 'all').flatMap(slot => slot.direction ? [slot.direction] : []))];
  const goals = coach.goal?.platforms.filter(row => page.view.platform === 'all' || row.platform === page.view.platform) ?? [];
  const target = coach.stage?.week && targetLabel(goals, coach.stage.week);
  const focus = coach.tries.find(row => week.some(slot => row.targetSlotId === slot.id ||
    (slot.workItemId && row.targetWorkItemId === slot.workItemId)));
  return <aside className={s.tasks}>
    <section className={s.week}>
      <header>
        <h3>{week.length ? (target ? '这周要拿到 ' + target + '，就做这 ' : '这周做这 ') + week.length + ' 条' : '这周还没排作品'}</h3>
        {facts.stage && <PlanMonth key={page.view.platform} page={page} />}
      </header>
      <div className={s.slots}>{week.map(slot => {
        const done = slot.published || slot.simulated;
        const palette = directionColor(slot.direction, directions);
        const color = completed[directions.indexOf(slot.direction ?? '')] ?? '#eeedea';
        return <button key={slot.id} data-today={slot.plannedOn === facts.today}
          style={slot.issue ? { color: '#9a4320' } : slot.published ? { background: color, color: palette.text } : undefined}
          aria-label={slot === next ? '去定选题' : undefined} title={slot.direction || '方向待定'}
          data-simulated={!slot.published && slot.simulated}
          onClick={() => open(slot.issue || slot.scheduled ? 'schedule' : done ? 'review' : slot.workItemId ? 'works' : 'topics', slot.id)}>
          <small>{displayDate(slot.plannedOn)}</small>
          <b>{slot.issue ? <>{slot.issue} · {slot.issue === '结果待核' ? '去核对' : '去处理'}</>
            : slot.scheduled && !slot.published ? '模拟已排'
            : done ? <><Check size={13} />{slot.published ? '已发布' : '已模拟'}</> : slot.workItemId ? '创作中' : '定选题'}</b>
          {slot.published && slot.scheduled && <small>另有模拟排期</small>}
          <span>{slot.title || slot.direction || '待复盘后确定方向'}</span>
          {slot.title && slot.direction && <small>{slot.direction}</small>}
        </button>;
      })}</div>
      {week.length > 0 && <p>已登记发布 {partial && '≥ '}{sent} / {week.length} 条，
        {partial ? '部分记录未读全' : sent === week.length ? '本周已完成' : '还差 ' + (week.length - sent) + ' 条'}
        {week.some(slot => slot.simulated) ? '，模拟发布不计入实绩。' : ''}</p>}
    </section>
    <section>
      <h3>要拿到这个数，这一段做这几件</h3>
      {focus && <p className={s.focus}>复盘定的重点 · {focus.change}</p>}
      <TaskProgress facts={facts} scope={page.view.platform} />
    </section>
  </aside>;
}

// A partial read gives a lower bound only. Never round a nearly-met goal up to 100%.
function progressPercent(goals: Goals) {
  if (!goals.length || goals.some(goal => goal.state === 'unknown')) return null;
  const ratios = [...new Set(goals.map(g => g.metric))].map(metric => {
    const rows = goals.filter(g => g.metric === metric);
    const credited = rows.reduce((sum, g) => sum + Math.min(g.value ?? 0, g.target), 0);
    return credited / rows.reduce((sum, g) => sum + g.target, 0);
  });
  return Math.floor(100 * Math.min(...ratios));
}

// The parallel check belongs to the initial view only. Opening positioning or
// returning from a different stage still needs a fresh ownership check.
function RecheckBrands({ children }: { children: ReactNode }) {
  const reads = useGoalReads();
  const brands = trpc.opc.businesses.useQuery(undefined, fresh);
  return <AccountReads.Provider value={{ ...reads, brands }}>{children}</AccountReads.Provider>;
}

function Coach({ page, actor }: { page: LoopPageProps; actor: string }) {
  const { facts, view: { platform } } = page;
  const coach = coachFacts(facts, platform);
  const stage = coach.stage;
  const current = Math.min(stage?.number ?? 0, phases.length - 1);
  const startedWithoutPlan = useRef(!facts.stage?.planRevision);
  const [focus, setFocus] = useState<number | null>();
  const Section = focus === undefined ? Fragment : RecheckBrands;
  const [history, setHistory] = useState(false);
  const selected = focus ?? current;
  const goals = coach.goal?.platforms.filter(row => platform === 'all' || row.platform === platform) ?? [];
  const day = stage && stageDay(stage.startsOn, facts.today);
  const planned = !!facts.stage?.planRevision;
  const later = facts.positionAvailable && stage && stage.number > 1;
  const verified = facts.lessons.filter(row => lessonGrade(row) === 'usable' &&
    (platform === 'all' || !row.platform || row.platform === platform)).length;
  const progress = progressPercent(goals);
  const streak = updateStreak(facts, platform);
  const chapter = phases[selected]!;
  const message = !stage ? '从当前账号的定位出发，定下前四周的目标。' :
    later && !goals.length ? '本阶段没有为这个平台设目标，可切换到全部平台查看。' :
    later && !planned ? '目标已经确认。点「看整个月」为这四周加新选题。' :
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
  const route = facts.dayActorId && planProgress(facts, 'all');
  const finishing = facts.positionAvailable && !facts.intakeClosed && day !== null && day > 28;
  if (history) return <History actor={actor} businessId={facts.businessId} transitions={facts.positionAvailable && !facts.intakeClosed}
    readOnly={page.readOnly} back={() => { setHistory(false); setFocus(null); }} />;
  return <section className={s.coach} aria-label="AI 教练" ref={revealPlan} tabIndex={-1}>
    <header className={s.hero}>
      <span className={s.avatar}><img src="/graylum-logo.png" width="26" height="26" alt="" /></span>
      <div><h2>AI 教练 {day !== null && stage?.week && <small>第 {day} 天</small>}</h2><p>{finishing ? '这四周结束了，先看小结，再决定下一阶段怎么做。' : message}</p>
        {stage && <small>已发只算已登记真实发布的作品，同一作品跨平台只算一次。</small>}
      </div>
      {stage && <dl>
        <div><dt>已发</dt><dd>{coach.published.atLeast && '≥ '}{coach.published.works} 条</dd></div>
        <div><dt>验证过的做法</dt><dd>{verified} 条</dd></div>
        <div><dt>连着更新</dt><dd>{streak === null ? '暂无数据' : streak + ' 周'}</dd></div>
      </dl>}
      {actor && <button className={s.link} onClick={() => setHistory(true)}>{finishing ? '查看阶段小结' : '阶段回看'}</button>}
    </header>
    {route && <WorkspaceToday page={page} route={[
      { done: route.published, total: route.total }, { done: route.tested, total: route.directions },
      { done: route.changed, total: route.tried },
    ]} />}
    <ol className={s.map} aria-label="阶段路线">
      {phases.map(([when, title], index) => {
        const percent = index < current ? 100 : index === current ? progress : null;
        return <li key={title} data-future={index > current}>
          <button aria-current={index === current ? 'step' : undefined} aria-pressed={selected === index}
            onClick={() => setFocus(index === current ? null : index)}>
            <small>{when}{index === current && ' · 现在'}</small>
            <b>{title}</b>
            <span className={s.track}><i style={{ width: Math.min(100, percent ?? 0) + '%' }} /></span>
            <span>{index === 0 && current > 0 ? '已定稿' : index === current ? targetLabel(goals) || '进行中'
              : index > current ? '未开始' : '已结束'}</span>
          </button>
        </li>;
      })}
    </ol>
    {selected !== current && <button className={s.link} onClick={() => setFocus(null)}>返回当前阶段</button>}
    <Section key={focus ?? "current"}>{selected === 0 || (selected === current && !planned && !later && !finishing) ? (page.readOnly ? <p>订阅后可继续制定计划。</p> :
      <Positioning facts={facts} canSwitch={page.view.canSwitch} />) :
      <div className={s.columns}>
        <section className={s.chapter}>
          <div>
            <small>{chapter[0]}{selected === current && stage && ' · ' + monthDay(stage.startsOn) + ' – ' + monthDay(stage.endsOn) + ' · '
              + (stage.timeZone === 'Asia/Shanghai' ? '上海时间' : stage.timeZone)}</small>
            <h3>{chapter[1]}</h3>
            <p>{selected > current ? '还没到这个阶段' : chapter[2]}</p>
          </div>
          {selected === current && actor &&
            <AdjustGoal actor={actor} facts={facts} scope={platform} platforms={page.view.brand.platforms.map(p => p.platform)}
              readOnly={page.readOnly} positioning={() => setFocus(0)} />}
          {selected === current && <GoalProgress facts={facts} scope={platform} />}
          {selected === current && !goals.length && <p>这个平台还没有目标。</p>}
        </section>
        {selected > current && <aside className={s.tasks}>
          <section><h3>大概要做的事</h3><ul>{ahead[selected].map(task => <li key={task}>{task}</li>)}</ul></section>
        </aside>}
        {selected === current && !!goals.length && <ThisWeek page={page} coach={coach} />}
      </div>}</Section>
  </section>;
}

export function GoalCanvas(props: LoopPageProps) {
  const { facts, view: { brand, platform } } = props;
  const { profile, membership } = useGoalReads();
  const unavailable = membership.isError;
  const [verified, setVerified] = useState({ brand: brand.id, actor: '' });
  const current = profile.isFetchedAfterMount && !profile.isError ? profile.data?.id ?? '' : '';
  const actor = current || (profile.isError && verified.brand === brand.id && profile.data?.id === verified.actor ? verified.actor : '');
  if (verified.actor !== actor || verified.brand !== brand.id) setVerified({ brand: brand.id, actor });
  if (facts.businessId !== brand.id) return null;
  const paid = !unavailable && membership.isFetchedAfterMount && ['pro', 'gold'].includes(membership.data?.level ?? '');
  return <>
    <div className={workspace.compactOnly}>
      {paid && <WeekRail {...props} />}
      <PlatformCards brand={brand} asOf={brand.asOf} scope={platform} onPick={props.onPick} />
    </div>
    {profile.isError && <p className={s.profileWarning} role="alert">暂时无法核对个人资料。
      <button className={s.link} onClick={() => void profile.refetch()}>重新读取资料</button></p>}
    {unavailable ? <p role="alert">暂时无法核对会员资格。
      <button className={s.link} onClick={() => void membership.refetch()}>重试</button></p> :
      !membership.isFetchedAfterMount ? <p role="status">正在核对会员资格…</p> :
        paid || facts.stage ?
          <Coach actor={actor} key={actor + brand.id} page={{ ...props, readOnly: !paid || props.readOnly }} /> : <p>订阅后可查看带练目标和计划。</p>}
    <div className={workspace.compactOnly}><MonthTotals brand={brand} asOf={brand.asOf} scope={platform} /></div>
  </>;
}
