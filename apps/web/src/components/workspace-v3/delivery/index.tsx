/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useState } from 'react';
import { Check, ChevronLeft, ChevronRight } from 'lucide-react';
import type { LoopPageProps } from '../loop-page';
import { directionColor } from '../positioning/month-grid';
import { PlatformIcon } from '../platform-icon';
import { PLATFORMS } from '../platforms';
import { calendar, planSlots, shift, slotName, type Slot } from './plan';
import { PublishPanel } from './publish';
import { Review } from './review';
import s from './delivery.module.css';

export function DeliveryCanvas(props: LoopPageProps) {
  const { view, facts, slotId } = props;
  const key = [facts.businessId, view.platform, view.tab, slotId, props.readOnly].join(':');
  if (view.brand.id !== facts.businessId) return null;
  return <div className={s.view} key={key}>
    {view.tab === 'schedule' ? <Schedule {...props} /> : <Review {...props} />}
  </div>;
}

function Schedule(props: LoopPageProps) {
  const { facts, slotId, open, view } = props;
  const slots = planSlots(facts, view.platform);
  const directions = [...new Set(slots.flatMap(row => row.direction ? [row.direction] : []))];
  const [picked, pick] = useState(slotId);
  const slot = slots.find(row => row.id === picked);
  const [day, setDay] = useState(slot?.plannedOn ?? facts.today);
  const [weekly, setWeekly] = useState(false);
  const dates = calendar(day, weekly);
  const period = weekly ? '周' : '个月';
  const select = (row: Slot) => {
    setDay(row.plannedOn);
    pick(row.id);
    requestAnimationFrame(() => document.getElementById('delivery-selection')?.focus());
  };
  return <>
    {slot && <section className={s.panel} id="delivery-selection" tabIndex={-1} aria-label="作品卡" key={slot.id}>
      <div className={s.row}>
        <strong>计划 {slot.plannedOn} · {slotName(slot)}</strong>
        <button type="button" onClick={() => pick(null)}>收起作品卡</button>
      </div>
      {slot.workItemId
        ? <PublishPanel {...props} slot={slot} workItemId={slot.workItemId} />
        : props.readOnly ? <p>尚未开始，订阅后可以创建作品。</p> : <div className={s.row}>
          <p>还没开始。先选题、写稿，保存后再模拟发布。</p>
          <button type="button" className={s.main} onClick={() => open('topics', slot.id)}>就做这条</button>
        </div>}
    </section>}
    {picked && !slot && <p role="status">这条安排已更改或不在当前平台，重新选一条吧。</p>}
    {!slots.length && <div className={s.row}>
      <p>这个平台还没有发布计划。</p>
      <button type="button" onClick={() => open('goals')}>去目标页</button>
    </div>}
    <section className={s.calendar} aria-label="发布排期表">
      <header className={s.toolbar}>
        <h2>{weekly ? dates[0] + ' – ' + dates[6] : day.slice(0, 4) + '年' + Number(day.slice(5, 7)) + '月'}</h2>
        <button type="button" aria-label={'上一' + period} onClick={() => setDay(shift(day, weekly, -1))}>
          <ChevronLeft size={16} /></button>
        <button type="button" aria-label={'下一' + period} onClick={() => setDay(shift(day, weekly, 1))}>
          <ChevronRight size={16} /></button>
        <button type="button" onClick={() => setDay(facts.today)}>今天</button>
        <small>虚线是计划 · ✓ 模拟成功</small>
        <span className={s.switch}>
          <button type="button" aria-pressed={!weekly} onClick={() => setWeekly(false)}>月</button>
          <button type="button" aria-pressed={weekly} onClick={() => setWeekly(true)}>周</button>
        </span>
      </header>
      {slots.length > 0 && <div className={s.legend} aria-label="内容方向">
        {Array.from(new Set(slots.map(row => row.direction))).map(direction =>
          <span key={direction ?? ''}><i style={{ background: directionColor(direction, directions) }} />{direction || '待定方向'}</span>)}
      </div>}
      <div className={s.days}>
        {Array.from('一二三四五六日').map(d => <span key={d}>周{d}</span>)}
        {dates.map(date => <div key={date} className={s.day} data-out={!weekly && date.slice(0, 7) !== day.slice(0, 7)}
          aria-current={date === facts.today ? 'date' : undefined}>
          <time dateTime={date}>{Number(date.slice(8))}</time>
          {slots.filter(row => row.plannedOn === date).map(row => {
            const platforms = row.platforms.filter(p => view.platform === 'all' || view.platform === p);
            const done = platforms.every(platform => facts.publications.some(p => p.simulated && p.state === 'published'
              && p.workItemId === row.workItemId && p.platform === platform));
            const title = [date, platforms.map(p => PLATFORMS[p].name).join('、'), slotName(row), done ? '模拟成功' : '计划'].join(' · ');
            return <button type="button" className={s.chip} key={row.id} aria-label={title} title={title}
              style={{ borderInlineStart: `3px solid ${directionColor(row.direction, directions)}` }}
              data-done={done} aria-pressed={picked === row.id} onClick={() => select(row)}>
              {done ? <Check size={14} /> : <b>计划</b>}
              <PlatformIcon platform={platforms[0]!} size={13} /><span>{slotName(row)}</span>
            </button>;
          })}
        </div>)}
      </div>
    </section>
    <div className={s.compactList}>
      {slots.filter(row => dates.includes(row.plannedOn)).map(row =>
        <button type="button" key={row.id} onClick={() => select(row)} aria-pressed={row.id === picked}>
          <time dateTime={row.plannedOn}>{row.plannedOn.slice(5)}</time>{slotName(row)}
        </button>)}
    </div>
    <small>计划日期只作提醒，不会自动发布。按 {facts.stage?.timeZone ?? 'UTC'} 显示。</small>
  </>;
}
