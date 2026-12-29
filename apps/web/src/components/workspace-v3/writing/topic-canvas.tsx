/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowDown, Check, Lightbulb, Sparkles, StickyNote } from 'lucide-react';
import { displayDate } from '../display-date';
import type { Slot } from '../delivery/plan';
import { PLATFORMS } from '../platforms';
import type { PlatformId } from '../workspace-types';
import type { Brief } from './directory-brief';
import s from './topic.module.css';

export type Idea = {
  id: string; source: string; direction: string; title: string; slot?: Slot;
  platforms: PlatformId[]; why: string; audience: string; angle: string; watch?: string; pain?: string;
};

const fields = { why: '为什么值得做', audience: '给谁看', angle: '打算怎么切', risk: '最要当心' };
export type Branch = {
  opened?: boolean; picked?: boolean; day?: string; draft?: string; notes?: string[];
  edits?: Partial<Record<keyof typeof fields, string>>;
};

type Props = {
  ideas: Idea[]; selected: string; select: (id: string) => void; directions: string[]; brief: Brief;
  branches: Record<string, Branch>; change: (id: string, branch: Branch) => void;
  more: () => number; back: () => void; position: () => void; hasWorks: boolean; children: ReactNode;
};

function Planner({ idea, branch, edit, select, next, more }: {
  idea?: Idea; branch: Branch; edit: (patch: Branch) => void;
  select: Props['select']; next?: Idea; more: () => void;
}) {
  const notes = branch.notes ?? [];
  const draft = branch.draft ?? '';
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (log.current && notes.length) log.current.scrollTop = log.current.scrollHeight;
  }, [notes.length]);
  return <aside className={s.dock} aria-label="选题策划">
    <header><Lightbulb size={18} /><b>AI 教练</b><span>选题策划</span>{!idea && <small>整批</small>}</header>
    {idea && <div className={s.context}>
      <div><b title={idea.title}>{idea.title}</b><small>这段对话只管这一条</small></div>
      <button onClick={() => select('')}>聊整批</button>
    </div>}
    <div ref={log} className={s.log}>
      <div className={s.hint}>
        {idea ? <p>{branch.picked ? '已试选这条。可以继续聊下一条，或返回整批。' : '想怎么讲这条？在「聊透」里改一改，或先记下想法。'}</p>
          : <p>点一条选题，下面会单独分出一支来聊。每一条的想法分开记录。</p>}
        {idea ? next && <button onClick={() => select(next.id)}>聊下一条</button>
          : <button onClick={more}>再出一批</button>}
      </div>
      {notes.map((note, i) => <p key={i}>{note}</p>)}
    </div>
    <form onSubmit={e => {
      e.preventDefault();
      if (draft.trim()) edit({ notes: [...notes, draft.trim()], draft: '' });
    }}>
      <textarea rows={2} aria-label="讨论草稿" placeholder={idea ? '比如，给谁看，改成……' : '我想做一条关于……'}
        maxLength={500} value={draft} onChange={e => edit({ draft: e.target.value })} />
      <div><small>切页、切平台或刷新会清空草稿</small>
        <button disabled={!draft.trim()} className={s.primary}><StickyNote size={14} />记下</button></div>
    </form>
  </aside>;
}

function Thread({ idea, index, active, branch, choose, edit }: {
  idea: Idea; index: number; active: boolean; branch: Branch; choose: () => void; edit: (patch: Branch) => void;
}) {
  const card = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (active) card.current?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [active]);
  const opened = active || branch.opened;
  const day = branch.day ?? idea.slot?.plannedOn;
  return <section className={s.thread} data-active={active} aria-label={'选题分支 ' + index}>
    <button ref={card} className={s.node} aria-pressed={active} onClick={choose}>
      <i>2.{index}</i>
      <span className={s.meta}><span>{idea.source}</span>{idea.direction || '未排期'}
        <small>{branch.picked ? '已试选' : active ? '正在聊' : opened ? '聊过' : ''}</small></span>
      <b>{idea.title}</b>
      {branch.picked ? <small>试选日期 · {day ? displayDate(day) : '未排期'}</small>
        : idea.slot && <small>原计划 · {displayDate(idea.slot.plannedOn)}</small>}
      <span className={s.reasons}>
        <span>好处</span><span>{branch.edits?.why ?? (idea.why || '待讨论')}</span>
        <span>给谁看</span><span>{branch.edits?.audience ?? (idea.audience || '待讨论')}</span>
      </span>
      {!opened && <small>点开，单独聊这条 <ArrowDown size={13} /></small>}
    </button>
    {opened && <>
      <details className={s.node} open={active}>
        <summary><i>3.{index}</i>聊透 <small>选题策划</small></summary>
        {!active && <button className={s.add} onClick={choose}>接着聊这条</button>}
        {(Object.keys(fields) as (keyof typeof fields)[]).map(key => <label key={key}>
          {fields[key]}
          <textarea rows={2} readOnly={!active} maxLength={500} placeholder="待讨论"
            value={branch.edits?.[key] ?? (key === 'risk' ? '' : idea[key])}
            onChange={e => edit({ edits: { ...branch.edits, [key]: e.target.value } })} />
        </label>)}
        <small>发哪里</small><p>{idea.platforms.map(p => PLATFORMS[p].name).join('、') || '待定'}</p>
      </details>
      <details className={s.node} open={active}>
        <summary><i>4.{index}</i>定下来 <small>{branch.picked ? '已试选' : '你'}</small></summary>
        <label>计划发布日
          <input type="date" disabled={!active} value={day ?? ''}
            onChange={e => edit({ day: e.target.value })} />
        </label>
        {active && <button className={s.primary} onClick={() => edit({ picked: !branch.picked })}>
          <Check size={15} />{branch.picked ? '先不定了' : '就做这条'}</button>}
        <small>仅试选，不更新计划</small>
      </details>
    </>}
  </section>;
}

export function TopicCanvas({ ideas, selected, select, brief, directions, branches, change,
  more: append, position, back, hasWorks, children }: Props) {
  const [added, setAdded] = useState(0);
  const more = () => setAdded(append());
  const current = ideas.find(x => x.id === selected);
  const id = current?.id ?? '';
  const branch = branches[id] ?? {};
  const picked = ideas.filter(x => branches[x.id]?.picked);
  const index = ideas.findIndex(x => x.id === id);
  const next = [...ideas.slice(index + 1), ...ideas.slice(0, index)].find(x => !branches[x.id]?.picked);
  function choose(key: string) {
    setAdded(0);
    if (key) change(key, { ...branches[key], opened: true });
    select(key);
  }
  const summary = useRef<HTMLElement>(null);
  const top = useRef<HTMLButtonElement>(null);
  useEffect(() => { top.current?.focus(); }, []);
  return <section className={s.canvas} aria-label="讨论选题">
    <div className={s.bar}>
      <button ref={top} onClick={back}><ArrowLeft size={15} />返回选题</button>
      <h2>{hasWorks ? '聊接下来的选题' : '聊第一周的选题'}</h2>
      <div className={s.switcher}>
        <span className={s.count} role="status" aria-atomic="true">
          {added > 0 && <>新增 {added} 条 · </>}共 {ideas.length} 条
        </span>
        {ideas.length > 0 && <select aria-label="切换选题" value={id} onChange={e => choose(e.target.value)}>
          <option value="">整批 · {ideas.length} 条选题</option>
          {ideas.map((idea, i) => <option key={idea.id} value={idea.id}>{i+1}. {idea.title}</option>)}
        </select>}
      </div>
      {picked.length > 0 && <button onClick={() => summary.current?.scrollIntoView({ block: 'nearest' })}>
        看汇总 {picked.length}</button>}
      <button onClick={more}><Sparkles size={14} />再出一批</button>
    </div>
    <div className={s.board}>
      <div className={s.tree} aria-label="选题画布" tabIndex={0}>
        <div className={s.path}>
          <details className={s.node}>
            <summary><i>1</i>依据 <small>选题策划</small>
              <span>{brief.line || '账号定位待补充'}</span></summary>
            <small>内容方向</small><p>{directions.join('、') || '待定'}</p>
            <button className={s.add} onClick={position}>查看完整定位</button>
          </details>
          <div className={s.fork}>
            {ideas.map((idea, i) => <Thread key={idea.id} idea={idea} index={i+1} active={idea.id === id}
              branch={branches[idea.id] ?? {}} choose={() => choose(idea.id)}
              edit={patch => change(idea.id, { ...branches[idea.id], ...patch, opened: true })} />)}
          </div>
          {!ideas.length && <button className={s.add} onClick={more}>还没有选题，先出一批</button>}
          <section ref={summary} className={s.node} aria-label="试选汇总">
            <i>5</i>
            <b>{picked.length ? '试选了 ' + picked.length + ' 条' : '定下来的选题汇到这里'}</b>
            {picked.map(x => {
              const day = branches[x.id]?.day ?? x.slot?.plannedOn;
              return <button key={x.id} onClick={() => choose(x.id)}>
                {x.title} · {day ? displayDate(day) : '未排期'}</button>;
            })}
            <small>本机预览，不会创建作品。要开始做，请返回选题目录。</small>
          </section>
        </div>
      </div>
      <Planner key={id} idea={current} next={next} branch={branch} edit={patch => change(id, { ...branch, ...patch })}
        select={choose} more={more} />
    </div>
    {children}
  </section>;
}
