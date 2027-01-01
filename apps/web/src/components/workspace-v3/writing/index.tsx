/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { displayDate } from '../display-date';
import { lazy, Suspense, useContext, useEffect, useRef, useState } from 'react';
import { ArrowRight, CalendarDays, PenLine } from 'lucide-react';
import { trpc } from '@/trpc/client';
import type { LoopPageProps } from '../loop-page';
import { Plan } from '../plan-reads';
import { planSlots, type Slot } from '../delivery/plan';
import { PLATFORMS } from '../platforms';
import { planTitle, startIssue } from './model';
import { Advice, TopicBasis } from './topic-context';
import { AccountBrief, WithBrief, type Brief } from './directory-brief';
import { TopicDirectory } from './topic-directory';
import { WorksDirectory } from './directories';
import d from './directory.module.css';
import { independentRows } from './directory-model';

import s from './writing.module.css';

type Selection = LoopPageProps & { slot: Slot; brief: Brief };

function Choose({ facts, view, slot, open, readOnly, brief }: Selection) {
  const [title, setTitle] = useState(slot.title ?? slot.direction ?? '');
  const [revision] = useState(slot.revision);
  const [issue, setIssue] = useState('');
  const [saving, setSaving] = useState(false);
  const [receipt, setReceipt] = useState<{ workItemId: string; origin: string }>();
  const plan = useContext(Plan)?.query;
  const start = trpc.growth.startWork.useMutation();
  const utils = trpc.useUtils();
  const busy = useRef(false);
  const mounted = useRef(false);
  const request = useRef<{ text: string; id: string } | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const linked = receipt && slot.state === 'taken' && slot.workItemId === receipt.workItemId;
  // Invalidation can resolve with a failed refetch. Wait for the plan (including a
  // read-only retry) to confirm this exact work before navigating.
  useEffect(() => {
    if (linked && !saving && !readOnly && !plan?.isError && location.href === receipt.origin) {
      open('works', slot.id);
    }
  }, [linked, receipt, saving, readOnly, plan?.isError, slot.id, open]);
  const [pick, choose] = useState('');
  const multi = !!facts.bindings && view.platform === 'all' && slot.platforms.length > 1;
  const platform = view.platform !== 'all' ? view.platform : multi
    ? slot.platforms.find(p => p === (pick || facts.primaryPlatform)) : slot.platforms[0];
  const video = slot.platforms.includes('youtube');
  async function create() {
    const text = title.trim();
    if (readOnly || receipt || busy.current || !platform || !text || text.length > 160 || slot.state !== 'open') return;
    busy.current = true;
    setSaving(true);
    setIssue('');
    try {
      const bindingId = facts.bindings?.[platform];
      if (facts.bindings && (!bindingId || facts.goals.find(g => g.platform === platform)?.bindingId !== bindingId)) {
        setIssue('请先回到定位画布，核对这个平台的定位并重新确认目标。');
        return;
      }
      const signature = JSON.stringify([text, platform, bindingId]);
      if (request.current?.text !== signature) request.current = { text: signature, id: crypto.randomUUID() };
      const origin = location.href;
      const { workItemId } = await start.mutateAsync({
        businessId: facts.businessId, platform, slotId: slot.id, expectedRevision: revision,
        requestId: request.current.id, title: text, ...(bindingId ? { bindingId } : {}),
      });
      // The canvas must not join a directory read that started before this work existed.
      if (mounted.current && location.href === origin) {
        setReceipt({ workItemId, origin });
        await utils.opc.library.cancel({ search: '', from: null, to: null });
      }
      await utils.growth.summary.invalidate({ businessId: facts.businessId });
    } catch (error) {
      setIssue(startIssue(error));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }
  // On a failed plan read the workspace already exposes a read-only retry.
  const reading = saving || plan?.isFetching;
  return <aside className={s.dock}>
    <h3><PenLine size={16} />选题策划</h3>
    <div className={s.details}>
      <small><CalendarDays size={14} /> {displayDate(slot.plannedOn)} · {platform && PLATFORMS[platform].name}</small>
      <h4>{slot.title || slot.direction || '准备一个新选题'}</h4>
      {multi && !receipt && !slot.workItemId && !readOnly && <label>这篇稿的主平台
        <select value={platform ?? ''} disabled={saving} onChange={e => choose(e.target.value)}>
          <option value="" disabled>请选择主平台</option>
          {slot.platforms.map(p => <option key={p} value={p}>{PLATFORMS[p].name}</option>)}
        </select></label>}
      {slot.direction && <p>内容方向 · {slot.direction}</p>}
      {video && <p>自录视频 · YouTube 只支持视频。
        {!readOnly && !slot.workItemId && '新建后可保存标题和简介，测试账号还可用模板模拟口播首稿。'}</p>}
      {!readOnly && platform && <TopicBasis brief={brief} facts={facts} platform={platform} slot={slot}
        title={slot.workItemId ? planTitle(slot) ?? '' : title} />}
      <Advice facts={facts} slot={slot} view={view} open={open} />
      {receipt && reading && <p role="status">正在读取作品…</p>}
      {receipt && !reading && !plan?.isError && !linked && <p role="alert">{startIssue(new Error('GROWTH_VERSION_CONFLICT'))}</p>}
      {!receipt && (slot.workItemId
        ? <button className={s.next} onClick={() => open('works', slot.id)}>打开作品 <ArrowRight size={15} /></button>
        : readOnly ? <p>可以查看原计划。订阅后可创建新作品。</p> : <>
          <label>定下选题
            <textarea aria-label="定下选题" rows={4} disabled={saving} value={title} maxLength={160}
              placeholder="这条想讲什么？" onChange={e => setTitle(e.target.value)} />
          </label>
          <small>{title.length} / 160 · 建成作品后可以另写发布标题</small>
          <button className={s.next} disabled={!platform || !title.trim() || title.trim().length > 160 || saving}
            onClick={create}>{saving ? '正在创建…' : '就做这条'} <ArrowRight size={15} /></button>
        </>)}
      {issue && <p role="alert">{issue}</p>}
    </div>
  </aside>;
}

const PlatformWorkspace = lazy(() => import('./platform-workspace').then(m => ({ default: m.PlatformWorkspace })));
const WorkCanvas = lazy(() => import('./work-canvas').then(m => ({ default: m.WorkCanvas })));

export function WritingCanvas(props: LoopPageProps) {
  const { view, facts, slotId, open } = props;
  if (view.brand.id !== facts.businessId) return null;
  const works = view.tab === 'works';
  const slots = planSlots(facts, view.platform).filter(slot => !works || slot.workItemId);
  if (works) slots.push(...independentRows(facts, view.platform));
  const selected = slots.find(slot => slot.id === slotId) ?? props.daySlot;
  if (facts.independentWorks && selected && (works || (!props.readOnly && !selected.workItemId && selected.state === 'open'))) {
    return <Suspense fallback={<p role="status">正在读取作品…</p>}>
      <PlatformWorkspace key={facts.businessId + ':' + selected.id} {...props} slot={selected}/>
    </Suspense>;
  }
  if (works && slotId && selected?.workItemId) {
    return <Suspense fallback={<p role="status">正在读取作品…</p>}>
      <WorkCanvas key={selected.workItemId} {...props} slot={selected} workItemId={selected.workItemId} />
    </Suspense>;
  }
  return <WithBrief page={props}>
    {brief => <section className={d.page} key={[view.brand.id, view.platform, view.tab, slotId].join(':')}>
      {(works || (selected && slotId)) && <AccountBrief page={props} brief={brief} />}
      {slotId && !selected && <p role="status">这项安排不在当前列表，请重新选择。</p>}
      {works ? <WorksDirectory page={props} slots={slots} />
        : selected && slotId ? <div className={s.frame}>
          <header className={s.header}>
            <h2>选题画布</h2>
            <button onClick={() => open('topics')}>返回选题目录</button>
          </header>
          <Choose {...props} slot={selected} brief={brief} />
        </div> : <TopicDirectory key={brief.version} page={props} slots={slots} brief={brief} />}
    </section>}
  </WithBrief>;
}
