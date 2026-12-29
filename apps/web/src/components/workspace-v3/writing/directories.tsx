/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { directionColor } from '../positioning/month-grid';
import { displayDate } from '../display-date';
import { useState } from 'react';
import { CalendarDays, ChevronRight, FileText, Lightbulb, Search, Video } from 'lucide-react';
import { trpc } from '@/trpc/client';
import { planSlots, slotName, type Slot } from '../delivery/plan';
import { fresh } from '../goal-canvas/positioning';
import type { LoopPageProps } from '../loop-page';
import { PlatformIcon } from '../platform-icon';
import { PLATFORMS } from '../platforms';
import type { PlatformId } from '../workspace-types';
import type { Brief } from './directory-brief';
import { topicState, weekLabel, weekOf, workState } from './directory-model';
import { findWork, planTitle } from './model';
import s from './directory.module.css';

type Props = { page: LoopPageProps; slots: Slot[] };
const directionOf = (slot: Slot) => slot.direction?.trim() || '方向待定';
const directions = (slots: Slot[]) => [...new Set(slots.map(directionOf))];

function DirectionDot({ slot, palette }: { slot: Slot; palette: string[] }) {
  const color = directionColor(slot.direction?.trim() || null, palette);
  return <span className={s.dot} style={{ background: color.border }} />;
}

function Platforms({ ids }: { ids: PlatformId[] }) {
  return <span className={s.platforms}>{ids.map(p => <span key={p} aria-label={PLATFORMS[p].name} title={PLATFORMS[p].name}>
    <PlatformIcon platform={p} size={16} /></span>)}</span>;
}

function Tabs<T extends string>({ labels, states, value, change }: {
  labels: readonly T[]; states: (string | string[])[]; value: string; change: (key: T) => void;
}) {
  return <div className={s.tabs}>{labels.map(label =>
    <button key={label} aria-pressed={value === label} onClick={() => change(label)}>
      {label}<small>{label === '全部' ? states.length : states.filter(state => Array.isArray(state) ? state.includes(label) : state === label).length}</small>
    </button>)}</div>;
}

function TopicCard({ page, brief, slot }: { page: LoopPageProps; brief: Brief; slot: Slot }) {
  const platforms = slot.platforms.filter(p => page.view.platform === 'all' || p === page.view.platform);
  const linked = brief.version && page.facts.goals.some(g => platforms.includes(g.platform) && g.positioningVersionId === brief.version);
  const original = planTitle(slot);
  const matches = linked && original ? brief.topics.filter(t => t.title.trim() === original) : [];
  const topic = matches.length === 1 ? matches[0] : null;
  const tests = typeof topic?.tests === 'string' && topic.tests.trim();
  const who = typeof topic?.forWhom === 'string' && topic.forWhom.trim();
  const audience = who || (linked && brief.audience) || '待补充';
  const action = slot.workItemId ? '打开作品' : page.readOnly ? '查看计划' : slot.title ? '开始做' : '定选题';
  const go = () => page.open(slot.workItemId ? 'works' : 'topics', slot.id);
  return <article className={s.topic}>
    <div className={s.line}>
      <span className={s.tag}>{slot.workItemId ? '已做成作品' : '计划'}</span>
      <Platforms ids={platforms} />
    </div>
    <button className={s.topicTitle} title={slot.title || undefined} onClick={go}>{slot.title || '待定选题'}</button>
    {!page.readOnly && <dl className={s.why}>
      {tests && <><dt>好处</dt><dd title={tests}>验证「{tests}」</dd></>}
      <dt>给谁看</dt><dd title={audience}>{audience}</dd>
    </dl>}
    <div className={s.line}><button className={s.action} onClick={go}>{action}</button>
      <small>计划 <time>{displayDate(slot.plannedOn)}</time></small></div>
  </article>;
}

export function TopicDirectory({ page, slots, brief }: Props & { brief: Brief }) {
  const labels = ['等你定', '定了没做', '已做成作品'] as const;
  const states = slots.map(topicState);
  const [tab, setTab] = useState<string>(labels.find(label => states.includes(label)) ?? labels[0]);
  const next = slots.filter(slot => !slot.workItemId);
  const linked = page.facts.goals.some(g => g.positioningVersionId === brief.version
    && (page.view.platform === 'all' || g.platform === page.view.platform));
  const available = linked ? brief.topics.filter(t => !page.facts.slots.some(slot => planTitle(slot) === t.title.trim())) : [];
  return <>
    {!!next.length && <button className={s.strip} onClick={() => page.open('schedule', next[0]!.id)}>
      <CalendarDays size={16} /><span>计划还有 {next.length} 条，下一条 {displayDate(next[0]!.plannedOn)}。
        {tab === labels[0] && available.length > 0 && '下方备选不占用计划。'}</span>
      <ChevronRight size={16} />
    </button>}
    <section className={s.directory} aria-label="选题目录">
      <Tabs labels={labels} states={states} value={tab} change={setTab} />
      {!slots.length && <p className={s.empty}>还没有可用的安排。<button onClick={() => page.open('goals')}>查看目标和计划</button></p>}
      <div className={s.columns}>
        {directions(slots).map((direction, _, palette) => {
          const items = slots.filter(slot => directionOf(slot) === direction);
          const shown = items.filter(slot => topicState(slot) === tab);
          return <section className={s.column} key={direction}>
            <header><i><Lightbulb size={17} /></i><b title={direction}>
              <DirectionDot slot={items[0]!} palette={palette} />{direction}</b>
              <small>已做 {items.filter(slot => slot.workItemId).length} 条</small></header>
            {shown.map(slot => <TopicCard key={slot.id} page={page} brief={brief} slot={slot} />)}
            {!shown.length && <p className={s.none}>{tab === labels[2] ? '还没做过' : tab === labels[1] ? '还没有定下的' : '暂无待定选题'}</p>}
          </section>;
        })}
      </div>
      {tab === labels[0] && !!available.length && <section className={s.pool}>
        <h3>定位备选 · 未排期</h3>
        <div className={s.columns}>{available.map((t,i) => <article key={i} className={s.topic}>
          <b title={t.title}>{t.title}</b><dl className={s.why}><dt>好处</dt><dd title={t.tests}>{t.tests || '待补充'}</dd>
            <dt>给谁看</dt><dd title={t.forWhom || brief.audience}>{t.forWhom || brief.audience || '待补充'}</dd></dl>
        </article>)}</div>
      </section>}
    </section>
  </>;
}

export function WorksDirectory(props: Props) {
  return props.slots.length ? <WithLibrary {...props} /> : <WorkRows {...props} />;
}

function WithLibrary(props: Props) {
  const library = trpc.opc.library.useQuery({ search: '', from: null, to: null }, fresh);
  return <>
    {library.isError && <p role="alert">暂时无法核对作品进度。<button onClick={() => void library.refetch()}>重新读取</button></p>}
    <WorkRows {...props} data={library.isFetchedAfterMount && !library.isError ? library.data : undefined} />
  </>;
}

function WorkRows({ page, slots, data }: Props & { data?: Parameters<typeof findWork>[0] }) {
  const { view, facts, open } = page;
  const [tab, setTab] = useState('全部');
  const [query, search] = useState('');
  const [direction, filter] = useState('');
  const choices = directions(slots);
  const selected = choices.includes(direction) ? direction : '';
  const plan = planSlots(facts, view.platform);
  const palette = directions(plan);
  const pending = plan.filter(slot => !slot.workItemId);
  const works = slots.filter(slot => !selected || directionOf(slot) === selected).map(slot => {
    const item = findWork(data, facts.businessId, slot.workItemId!);
    const history = view.brand.works.find(work => work.id === slot.workItemId)?.publications ?? [];
    const state = workState(slot, view.platform, item, facts.publications, history);
    const statuses = state.confirmation && state.status === '已发布' ? ['已发布', '模拟成功'] : [state.status];
    return { slot, title: item?.title || slotName(slot), statuses, ...state };
  });
  const shown = works.filter(w => (tab === '全部' || w.statuses.includes(tab)) && w.title.toLowerCase().includes(query.trim().toLowerCase()));
  const weeks = [...new Set(shown.map(w => weekOf(w.slot.plannedOn)))];
  return <>
    {!!pending.length && !page.readOnly && <button className={s.strip} onClick={() => open('topics')}>
      <Lightbulb size={16} /><span>选题池里还有 {pending.length} 条计划待做</span>＋ 新作品 <ChevronRight size={16} /></button>}
    <div className={s.toolbar}>
      <Tabs labels={['全部','正在做','已排期','已发布','模拟成功']} value={tab} change={setTab} states={works.map(w => w.statuses)} />
      <label><Search size={16} /><input value={query} placeholder="搜标题" aria-label="搜作品标题" onChange={e => search(e.target.value)} /></label>
      <select aria-label="内容方向" value={selected} onChange={e => filter(e.target.value)}>
        <option value="">全部内容方向</option>
        {choices.map(d => <option key={d} value={d}>{d}</option>)}
      </select>
    </div>
    {works.some(w => w.confirmation) && <small>模拟发布不计入实绩。同一作品若也真实发布，两栏各计一次。</small>}
    {!slots.length ? <p className={s.empty}>还没有作品，先定下一个选题。<button onClick={() => open('topics')}>去选题</button></p>
      : !shown.length && <p className={s.empty}>没有符合筛选条件的作品。<button onClick={() => {
        search(''); filter(''); setTab('全部');
      }}>清除筛选</button></p>}
    {weeks.map(week => {
      const group = shown.filter(w => weekOf(w.slot.plannedOn) === week);
      return <section className={s.group} key={week}>
        <h3>{weekLabel(week, facts.today)} <small>{group.length}</small></h3>
        {group.map(({ slot, title, step, platforms, badge, confirmation }) => <div className={s.work} key={slot.id}>
          <button className={s.workRow} onClick={() => open('works', slot.id)}>
            <span className={s.thumb}>{platforms.includes('youtube') ? <Video size={15} /> : <FileText size={15} />}</span>
            <b title={title}>{title}</b>
            <span className={s.direction} title={directionOf(slot)}>
              <DirectionDot slot={slot} palette={palette} />{directionOf(slot)}</span>
            <span className={s.progress}><small>{step}</small></span>
            <Platforms ids={platforms} />
            <time dateTime={slot.plannedOn}>{slot.id.startsWith('work-') ? '创建' : '计划'} {displayDate(slot.plannedOn)}</time>
            <span className={s.tag}>{badge}</span>
          </button>
          {confirmation && !slot.id.startsWith('work-') && <button className={s.review}
            onClick={() => open('review', slot.id, confirmation.platform)}>看复盘</button>}
        </div>)}
      </section>;
    })}
  </>;
}
