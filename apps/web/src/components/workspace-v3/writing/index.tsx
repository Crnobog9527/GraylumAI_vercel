/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowRight, CalendarDays, PenLine } from 'lucide-react';
import { trpc } from '@/trpc/client';
import type { LoopPageProps } from '../loop-page';
import { planSlots, type Slot } from '../delivery/plan';
import { PLATFORMS } from '../platforms';
import { startIssue } from './model';
import { Advice, TopicBasis } from './topic-context';
import { WorkCanvas } from './work-canvas';
import s from './writing.module.css';

type Selection = LoopPageProps & { slot: Slot };

function Choose({ facts, view, slot, open, readOnly }: Selection) {
  const [title, setTitle] = useState(slot.title ?? slot.direction ?? '');
  const [revision] = useState(slot.revision);
  const [issue, setIssue] = useState('');
  const [saving, setSaving] = useState(false);
  const start = trpc.growth.startWork.useMutation();
  const utils = trpc.useUtils();
  const busy = useRef(false);
  const mounted = useRef(false);
  const request = useRef<{ text: string; id: string } | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const platform = view.platform === 'all' ? slot.platforms[0] : view.platform;
  const video = slot.platforms.includes('youtube');
  async function create() {
    const text = title.trim();
    if (readOnly || busy.current || !platform || !text || text.length > 160 || slot.state !== 'open') return;
    busy.current = true;
    setSaving(true);
    setIssue('');
    try {
      if (request.current?.text !== text) request.current = { text, id: crypto.randomUUID() };
      const origin = location.href;
      await start.mutateAsync({
        businessId: facts.businessId, platform, slotId: slot.id, expectedRevision: revision,
        requestId: request.current.id, title: text,
      });
      await utils.growth.summary.invalidate({ businessId: facts.businessId });
      if (mounted.current && location.href === origin) open('works', slot.id);
    } catch (error) {
      setIssue(startIssue(error));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }
  return <aside className={s.dock}>
    <h3><PenLine size={16} />选题策划</h3>
    <div className={s.details}>
      <small><CalendarDays size={14} /> {slot.plannedOn} · {platform && PLATFORMS[platform].name}</small>
      <h4>{slot.title || slot.direction || '准备一个新选题'}</h4>
      {slot.direction && <p>内容方向 · {slot.direction}</p>}
      {video && <p>自录视频 · YouTube 只支持视频。{!slot.workItemId && '新建后可保存标题和简介，测试账号还可用模板模拟口播首稿。'}</p>}
      {!readOnly && platform && <TopicBasis facts={facts} platform={platform} title={title} />}
      <Advice facts={facts} slot={slot} view={view} open={open} />
      {slot.workItemId
        ? <button className={s.next} onClick={() => open('works', slot.id)}>打开作品 <ArrowRight size={15} /></button>
        : readOnly ? <p>可以查看原计划。订阅后可创建新作品。</p> : <>
          <label>定下选题
            <textarea aria-label="定下选题" rows={4} disabled={saving} value={title} maxLength={160}
              placeholder="这条想讲什么？" onChange={e => setTitle(e.target.value)} />
          </label>
          <small>{title.length} / 160 · 建成作品后可以另写发布标题</small>
          <button className={s.next} disabled={!platform || !title.trim() || title.trim().length > 160 || saving}
            onClick={create}>{saving ? '正在创建…' : '就做这条'} <ArrowRight size={15} /></button>
        </>}
      {issue && <p role="alert">{issue}</p>}
    </div>
  </aside>;
}

export function WritingCanvas(props: LoopPageProps) {
  const { view, facts, slotId, open } = props;
  if (view.brand.id !== facts.businessId) return null;
  const works = view.tab === 'works';
  const slots = planSlots(facts, view.platform).filter(slot => !works || slot.workItemId);
  const selected = slotId ? slots.find(slot => slot.id === slotId) : slots[0];
  if (works && slotId && selected?.workItemId) {
    return <WorkCanvas key={selected.workItemId} {...props} slot={selected} workItemId={selected.workItemId} />;
  }
  return <section className={s.frame}>
    <header className={s.header}>
      <h2>{works ? '作品' : '选题画布'}</h2>
      <small>{slots.length} 条 · 按计划日期</small>
      {works && !props.readOnly && <button onClick={() => open('topics')}>＋ 新作品</button>}
    </header>
    <div className={s.canvas}>
      <div className={s.flow}>
        <div className={s.basis}>
          <b>{works ? '当前计划的作品' : '选题依据'}</b>
          <p>{view.brand.name} · {view.platform === 'all' ? '全部平台' : PLATFORMS[view.platform].name}</p>
          {!works && facts.stage && <span>第 {facts.stage.number} 阶段 · 从已确认的计划里选一条</span>}
          {!slots.length && <p>{works ? '还没有作品，先定下一个选题。' : '还没有可用的安排。'}
            <button onClick={() => open(works ? 'topics' : 'goals')}>{works ? '去选题' : '查看目标和计划'}</button></p>}
          {slotId && !selected && <p role="status">这项安排不在当前列表，请重新选择。</p>}
        </div>
        <div className={s.branches}>
          {slots.map((slot, index) => <button key={slot.id} aria-pressed={!works && selected === slot}
            className={s.card} onClick={() => open(view.tab, slot.id)}>
            <i>{works ? index + 1 : `2.${index + 1}`}</i>
            <small>{slot.plannedOn} · {slot.platforms.map(p => PLATFORMS[p].name).join(' / ')}</small>
            <b>{slot.title || slot.direction || '待定选题'}</b>
            <span>{works ? '打开作品' : slot.workItemId ? '已建成作品' : '选择这条'} <ArrowRight size={13} /></span>
          </button>)}
        </div>
      </div>
      {!works && selected && <Choose key={selected.id + view.platform} {...props} slot={selected} />}
    </div>
  </section>;
}
