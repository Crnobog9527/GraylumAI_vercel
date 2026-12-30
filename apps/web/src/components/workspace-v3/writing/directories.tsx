/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { directionColor } from '../positioning/month-grid';
import { displayDate } from '../display-date';
import { useContext, useEffect, useState } from 'react';
import { ChevronRight, FileText, Lightbulb, Search, Video } from 'lucide-react';
import { WorkLibrary } from '../directory-reads';
import { planSlots, slotName, type Slot } from '../delivery/plan';
import type { LoopPageProps } from '../loop-page';
import { PlatformIcon } from '../platform-icon';
import { PLATFORMS } from '../platforms';
import type { PlatformId } from '../workspace-types';
import { weekLabel, weekOf, workState } from './directory-model';
import { DayContext, dayScope } from '../goal-canvas/today';
import { DirectoryView } from './directory-view';
import { findWork } from './model';
import s from './directory.module.css';

type Props = { page: LoopPageProps; slots: Slot[] };
const directionOf = (slot: Slot) => slot.direction?.trim() || '方向待定';
const directions = (slots: Slot[]) => [...new Set(slots.map(directionOf))];

function DirectionDot({ slot, palette }: { slot: Slot; palette: string[] }) {
  const color = directionColor(slot.direction?.trim() || null, palette);
  return <span className={s.dot} style={{ background: color.border }} />;
}

export function Platforms({ ids }: { ids: PlatformId[] }) {
  return <span className={s.platforms}>{ids.map(p => <span key={p} aria-label={PLATFORMS[p].name} title={PLATFORMS[p].name}>
    <PlatformIcon platform={p} size={16} /></span>)}</span>;
}

export function Tabs<T extends string>({ labels, states, value, change }: {
  labels: readonly T[]; states: (string | string[])[]; value: string; change: (key: T) => void;
}) {
  return <div className={s.tabs}>{labels.map(label =>
    <button key={label} aria-pressed={value === label} onClick={() => change(label)}>
      {label}<small>{label === '全部' ? states.length : states.filter(state => Array.isArray(state) ? state.includes(label) : state === label).length}</small>
    </button>)}</div>;
}

export function WorksDirectory(props: Props) {
  return props.slots.length ? <WithLibrary {...props} /> : <WorkRows {...props} />;
}

function WithLibrary(props: Props) {
  const library = useContext(WorkLibrary)!;
  return <>
    {library.isError && <p role="alert">暂时无法核对作品进度。<button onClick={() => void library.refetch()}>重新读取</button></p>}
    <WorkRows {...props} data={library.isFetchedAfterMount && !library.isError ? library.data : undefined} />
  </>;
}

// Keep a single return trip in this tab. Never write a search phrase to storage or the URL.
type DirectoryTrip = { scope: string; tab: string; query: string; direction: string; grid: boolean };
let trip: DirectoryTrip | undefined;
function remember(value?: DirectoryTrip) { trip = value; }

function WorkRows({ page, slots, data }: Props & { data?: Parameters<typeof findWork>[0] }) {
  const { view, facts, open } = page;
  const scope = facts.businessId + '/' + view.platform;
  const [saved] = useState(() => trip?.scope === scope ? trip : undefined);
  const [tab, setTab] = useState(saved?.tab ?? '全部');
  const [query, search] = useState(saved?.query ?? '');
  const [direction, filter] = useState(saved?.direction ?? '');
  const [grid, setGrid] = useState(saved?.grid ?? false);
  useEffect(() => { remember(); }, []);
  const day = useContext(DayContext);
  const priorities = new Map<string, string>();
  if (day?.data?.businessId === facts.businessId && !day.busy && !day.stale && !day.unconfirmed) {
    for (const task of dayScope(day.data, view.platform).rows) {
      if (!task.workId || task.status === 'done') continue;
      const level = task.manual ?? task.auto;
      if (level < (priorities.get(task.workId) ?? 'Z')) priorities.set(task.workId, level);
    }
  }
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
    return { slot, priority: priorities.get(slot.workItemId!), title: item?.title || slotName(slot), statuses, ...state };
  });
  const shown = works.filter(w => (tab === '全部' || w.statuses.includes(tab)) && w.title.toLowerCase().includes(query.trim().toLowerCase()));
  const weeks = [...new Set(shown.map(w => weekOf(w.slot.plannedOn)))];
  const currentWeek = weekOf(facts.today);
  weeks.sort((a,b) => {
    if (a >= currentWeek && b >= currentWeek) return a.localeCompare(b);
    return b.localeCompare(a);
  });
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
      <DirectoryView grid={grid} change={setGrid} />
      {(query || selected || tab !== '全部') && <button onClick={() => {
        search(''); filter(''); setTab('全部');
      }}>清除筛选</button>}
    </div>
    {works.some(w => w.confirmation) && <small>模拟发布不计入实绩。同一作品若也真实发布，两栏各计一次。</small>}
    {!slots.length ? <p className={s.empty}>还没有作品，先定下一个选题。<button onClick={() => open('topics')}>去选题</button></p>
      : !shown.length && <p className={s.empty}>没有符合筛选条件的作品。</p>}
    {weeks.map(week => {
      const group = shown.filter(w => weekOf(w.slot.plannedOn) === week);
      return <section className={s.group} key={week}>
        <h3>{weekLabel(week, facts.today)} <small>{group.length}</small></h3>
        <div className={grid ? s.grid : undefined}>
        {group.map(({ slot, title, priority, step, platforms, badge, confirmation }) => <div className={s.work} key={slot.id}>
          <button className={s.workRow} onClick={() => {
            remember({ scope, tab, query, direction: selected, grid });
            open('works', slot.id);
          }}>
            <span aria-hidden={!priority} className={s.priority} data-level={priority}
              title={priority ? '今日未完成任务的最高优先级' : '暂无今日优先级'}>
              {priority ?? '—'}</span>
            <span className={s.thumb}>{platforms.includes('youtube') ? <Video size={15} /> : <FileText size={15} />}{grid && <small>暂无封面</small>}</span>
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
        </div>
      </section>;
    })}
  </>;
}
