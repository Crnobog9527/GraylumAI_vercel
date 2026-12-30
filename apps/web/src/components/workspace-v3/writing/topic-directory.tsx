/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { topicEvidence } from './topic-context';
import { useState } from 'react';
import { CalendarDays, ChevronRight, Lightbulb, Plus, Sparkles } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { topicPreviewEnabled } from '@/lib/site-config';
import { displayDate } from '../display-date';
import type { LoopPageProps } from '../loop-page';
import type { Slot } from '../delivery/plan';
import { directionColor } from '../positioning/month-grid';
import { AccountBrief, type Brief } from './directory-brief';
import { Platforms, Tabs } from './directories';
import { topicState } from './directory-model';
import { planTitle } from './model';
import { TopicCanvas, type Idea, type Branch } from './topic-canvas';
import s from './directory.module.css';
import t from './topic.module.css';

type Props = { page: LoopPageProps; slots: Slot[]; brief: Brief };
const clean = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const labels = ['等你定', '定了没做', '已做成作品'] as const;

function directory({ page, slots, brief }: Props) {
  const { facts, view, readOnly } = page;
  const platforms = facts.goals.filter(g => !readOnly && brief.version && g.positioningVersionId === brief.version
    && (view.platform === 'all' || g.platform === view.platform)).map(g => g.platform);
  const topics = platforms.length ? brief.topics : [];
  function fields(topic?: Brief['topics'][number], linked = true) {
    return {
      why: clean(topic?.tests) ? '验证「' + clean(topic?.tests) + '」' : '',
      audience: clean(topic?.forWhom) || (linked ? brief.audience : ''),
      angle: clean(topic?.howToShoot), watch: clean(topic?.watch), pain: clean(topic?.pain),
    };
  }
  const plans: Idea[] = slots.map(slot => {
    const ids = slot.platforms.filter(p => view.platform === 'all' || view.platform === p);
    const linked = ids.some(p => platforms.includes(p));
    const { topic, suggestion } = linked ? topicEvidence(brief, planTitle(slot) ?? '', slot.direction) : {};
    const details = fields(topic, linked);
    if (suggestion) details.why = '验证「' + suggestion + '」';
    return {
      id: 'plan:' + slot.id, title: slot.title?.trim() || '待定选题', slot, platforms: ids,
      direction: slot.direction?.trim() || '方向待定', source: slot.workItemId ? '已做成作品' : suggestion ? '按方向补题' : '计划',
      ...details,
    };
  });
  const pool: Idea[] = topics.flatMap((topic, index) => {
    const title = topic.title.trim();
    if (facts.slots.some(slot => slot.platforms.some(p => platforms.includes(p)) && planTitle(slot) === title)) return [];
    const direction = brief.pillars.find(d => d === clean(topic.pillar)) ?? '';
    return [{ id: 'report:' + index + ':' + title, title, platforms, source: '定位推荐', direction, ...fields(topic) }];
  });
  // Match LocalPlan's UTF-16 limit without splitting a trailing emoji.
  const pillars = brief.local ? [brief.local.topic.slice(0, 80).replace(/[\uD800-\uDBFF]$/, '').trim()] : brief.pillars;
  const directions = [...new Set([...plans.map(p => p.direction), ...(platforms.length ? pillars : [])])];
  return { plans, pool, directions, platforms };
}

export function TopicDirectory({ page, slots, brief }: Props) {
  const preview = !page.readOnly && topicPreviewEnabled();
  const { plans, pool, directions, platforms } = directory({ page, slots, brief });
  const next = slots.filter(slot => !slot.workItemId);
  const [extra, setExtra] = useState<Idea[]>([]);
  const [dialog, show] = useState<string | null>(null);
  const [focus, select] = useState<string | null>(null);
  const [branches, update] = useState<Record<string, Branch>>({});
  const ideas = [...plans, ...pool, ...(preview ? extra : [])];
  const state = (idea: Idea) => idea.slot ? topicState(idea.slot) : labels[0];
  const states = ideas.map(state);
  const [selectedTab, setTab] = useState<string>();
  const tab = selectedTab ?? labels.find(label => states.includes(label)) ?? labels[0];
  const detail = ideas.find(x => x.id === dialog);
  function discuss(id = '') {
    show(null);
    if (id) update(old => ({ ...old, [id]: { ...old[id], opened: true } }));
    select(id);
  }
  function more(direction?: string) {
    const group = direction ? [direction] : directions.length ? directions : ['方向待定'];
    const additions = group.map((name, i) => {
      const examples = ['第一次尝试，先做哪一步？', '我踩过的三个坑', '两种做法，怎么选？'];
      const count = extra.filter(x => x.direction === name).length;
      const subject = name === '方向待定' ? '我的第一条内容' : name;
      return {
        id: 'example:' + (extra.length + i), direction: name, source: '模拟',
        title: subject + ' · ' + examples[(count + i) % examples.length] + (count >= 3 ? '（第' + (count+1) + '条）' : ''),
        why: '用一个具体例子讲清「' + subject + '」', audience: brief.audience || '刚开始了解这个话题的人',
        angle: '先展示结果，再拆开讲关键步骤', platforms,
      };
    });
    setExtra([...extra, ...additions]);
    setTab(labels[0]);
    return additions.length;
  }
  const columns = [...new Set([...directions, ...extra.map(x => x.direction)])];
  if (preview && focus !== null) return <TopicCanvas ideas={ideas.filter(x => !x.slot?.workItemId)}
    brief={brief} directions={columns} selected={focus} select={select} branches={branches}
    change={(id, branch) => update(old => ({ ...old, [id]: branch }))}
    more={() => more()} back={() => select(null)} position={() => show('position')}
    hasWorks={slots.some(x => x.workItemId)}>{positionDialog()}</TopicCanvas>;

  function positionDialog() {
    return <Dialog open={dialog === 'position'} onOpenChange={open => !open && show(null)}>
      <DialogContent tone="light" className={t.sheet}>
        <DialogTitle>账号定位</DialogTitle>
        <DialogDescription>内容方向 · {columns.join('、') || '待补充'}</DialogDescription>
        <p>{brief.body || brief.line || '还没有完整定位'}</p>
        <small>调整方向需要重新讨论定位。教练对话尚未接通。</small>
        <button className={t.primary} onClick={() => page.open('goals')}>前往定位画布</button>
      </DialogContent>
    </Dialog>;
  }
  function actions(idea: Idea) {
    const { slot, id } = idea;
    const action = slot?.workItemId ? '打开作品' : page.readOnly ? '查看计划' : slot?.title ? '开始做' : '定选题';
    return <div className={s.line}>
      {preview && !slot?.workItemId && <button className={s.action} onClick={() => discuss(id)}>
        {slot?.title ? '再聊聊' : '聊这条'}</button>}
      {slot && <button className={s.action} onClick={() => page.open(slot.workItemId ? 'works' : 'topics', slot.id)}>{action}</button>}
      {slot && <small>计划 <time>{displayDate(slot.plannedOn)}</time></small>}
    </div>;
  }
  function card(idea: Idea) {
    const { slot, id, title, why, audience } = idea;
    const reason = slot?.title && !slot.workItemId && !page.readOnly && (why || idea.angle || idea.pain || idea.watch);
    const open = () => {
      if (slot && !(preview && reason)) {
        page.open(slot.workItemId ? 'works' : 'topics', slot.id);
      } else show(id);
    };
    return <article key={id} className={s.topic}>
      <div className={s.line}>
        <span className={s.tag}>{idea.source}</span>
        <Platforms ids={idea.platforms} />
        {!preview && reason && <button className={t.reason} onClick={() => show(id)}>推荐理由</button>}
      </div>
      <button className={s.topicTitle} title={title} onClick={open}>{title}</button>
      {!page.readOnly && !slot?.workItemId && <dl className={s.why}>
        {why && <><dt>好处</dt><dd title={why}>{why}</dd></>}
        <dt>给谁看</dt><dd title={audience}>{audience || '待补充'}</dd>
      </dl>}
      {slot?.title && !slot.workItemId && idea.angle && <small>切法 · {idea.angle}</small>}
      {(preview || slot) && actions(idea)}
    </article>;
  }
  return <>
    <AccountBrief page={page} brief={brief} />
    {!!next.length && <button className={s.strip} onClick={() => page.open('schedule', next[0]!.id)}>
      <CalendarDays size={16} /><span>计划还有 {next.length} 条，下一条 {displayDate(next[0]!.plannedOn)}。
        {tab === labels[0] && pool.length > 0 && '下方备选不占用计划。'}</span>
      <ChevronRight size={16} />
    </button>}
    <section className={s.directory} aria-label="选题目录">
      <div className={s.toolbar}>
        <Tabs labels={labels} states={states} value={tab} change={setTab} />
        {preview && <div className={t.actions}>
          <button onClick={() => show('position')}>加减内容方向</button>
          <button className={s.action} onClick={() => more()}><Sparkles size={14} />再出一批</button>
          <button className={t.primary} onClick={() => discuss()}>和策划聊选题</button>
        </div>}
      </div>
      {preview && <small role="status">本机预览 · 新增 {extra.length} 条模拟选题，讨论和试选不会保存。</small>}
      {!slots.length && <p className={s.empty}>还没有可用的安排。<button onClick={() => page.open('goals')}>查看目标和计划</button></p>}
      <div className={s.columns}>
        {columns.map(direction => {
          const items = [...plans, ...extra].filter(x => x.direction === direction);
          const shown = items.filter(x => state(x) === tab);
          return <section className={s.column} key={direction}>
            <header><i><Lightbulb size={17} /></i><b title={direction}>
              <span className={s.dot} style={{ background: directionColor(direction === '方向待定' ? null : direction, columns).border }} />{direction}</b>
              <small>已做 {items.filter(x => x.slot?.workItemId).length} 条</small></header>
            {shown.map(card)}
            {preview && tab === labels[0] ? <button className={t.add} onClick={() => more(direction)}>
              <Plus size={14} />{shown.length ? '再补一条' : '这个方向没有候选，补一条'}</button>
              : !shown.length && <p className={s.none}>{tab === labels[2] ? '还没做过' : tab === labels[1] ? '还没有定下的' : '暂无待定选题'}</p>}
          </section>;
        })}
      </div>
      {tab === labels[0] && !!pool.length && <section className={s.pool}>
        <h3>定位备选 · 未排期</h3>
        <div className={s.columns}>{pool.map(card)}</div>
      </section>}
    </section>
    {preview && positionDialog()}
    {detail && !page.readOnly && <Dialog open onOpenChange={open => !open && show(null)}>
      <DialogContent tone="light" className={t.sheet}>
        <DialogTitle>{detail.title}</DialogTitle>
        <DialogDescription>{detail.source} · {detail.direction || '未排期'}</DialogDescription>
        <dl>
          {detail.why && <><dt>做了有什么好处</dt><dd>{detail.why}</dd></>}
          <dt>给谁看</dt><dd>{detail.audience || '待补充'}</dd>
          {detail.pain && <><dt>解决什么问题</dt><dd>{detail.pain}</dd></>}
          {detail.angle && <><dt>打算怎么切</dt><dd>{detail.angle}</dd></>}
          {detail.watch && <><dt>看哪个数</dt><dd>{detail.watch}</dd></>}
        </dl>
        {(preview || detail.slot) && actions(detail)}
      </DialogContent>
    </Dialog>}
  </>;
}
