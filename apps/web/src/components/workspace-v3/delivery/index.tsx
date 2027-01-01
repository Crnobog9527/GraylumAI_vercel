/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { Fragment, useEffect, useEffectEvent, useRef, useState } from 'react';
import type { GrowthPublication } from '@repo/api/src/shared/growth';
import { trpc } from '@/trpc/client';
import { createPortal } from 'react-dom';
import { Check, ChevronLeft, ChevronRight, TriangleAlert, X } from 'lucide-react';
import type { LoopPageProps } from '../loop-page';
import { directionColor } from '../positioning/month-grid';
import { PlatformIcon } from '../platform-icon';
import { PLATFORMS } from '../platforms';
import type { PlatformId } from '../workspace-types';
import { calendar, calendarEntries, planSlots, priorityRow, shift, slotName, type Slot } from './plan';
import { displayDate, monthDay } from '../display-date';
import { PublishPanel } from './publish';
import { Review } from './review';
import s from './delivery.module.css';
import { DraftButton, DraftCard, DraftDialog, DraftWindow, draftHour, type DraftEvent } from '../schedule/calendar';
import { simulationLabels } from '../schedule/simulation';

export function DeliveryCanvas(props: LoopPageProps) {
  const { facts, slotId, view, publicationId } = props;
  if (view.brand.id !== facts.businessId) return null;
  if (slotId && publicationId && facts.publications.length >= 200 && !facts.publications.some(p => p.id === publicationId)) {
    const cursor = facts.publications.at(-1)!.id;
    return <OlderPublication key={[facts.businessId, publicationId, cursor].join(':')}
      {...props} publicationId={publicationId} cursor={cursor} />;
  }
  return <DeliveryDetail {...props} />;
}

// Summary and history use the same descending (created_at, id) cursor. Read beyond
// the summary only for an explicit task link, and only add its own record.
function OlderPublication(props: LoopPageProps & { publicationId: string; cursor: string }) {
  const { facts, publicationId, cursor } = props;
  const { businessId } = facts;
  const api = trpc.useUtils().client.growth;
  const [found, setFound] = useState<GrowthPublication | null>();
  const read = useEffectEvent((after: string) => api.publications.query({ businessId, cursor: after, limit: 100 }));
  useEffect(() => {
    let stopped = false;
    async function find() {
      let after = cursor;
      while (!stopped) {
        const { rows, nextCursor } = await read(after);
        const match = rows.find(p => p.id === publicationId);
        if (match || !nextCursor || nextCursor === after) return match ?? null;
        after = nextCursor;
      }
      return null;
    }
    void find().catch(() => null).then(row => { if (!stopped) setFound(row); });
    return () => { stopped = true; };
  }, [businessId, cursor, publicationId, facts.asOf]);
  if (found === undefined) return <p role="status">正在核对早期发布记录…</p>;
  return <DeliveryDetail {...props} facts={found ? { ...facts, publications: [...facts.publications, found] } : facts} />;
}

function DeliveryDetail(props: LoopPageProps) {
  const { view, facts, slotId } = props;
  const key = [facts.businessId, view.platform, view.tab, slotId, props.publicationId, props.scheduleDate, props.readOnly].join(':');
  return <div className={s.view} key={key}>
    {view.tab === 'schedule' ? <Schedule {...props} /> : <Review {...props} />}
  </div>;
}

function WorkDialog({ slot, close, initialPlatform, ...props }: LoopPageProps & {
  slot: Slot; close: () => void; initialPlatform?: PlatformId;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className={s.dialog} aria-label="作品卡" onCancel={event => { event.preventDefault(); close(); }}>
    <header>
      <strong>{slotName(slot)}</strong>
      <button type="button" aria-label="收起作品卡" onClick={close}><X size={18} /></button>
    </header>
    <div className={s.dialogBody}>
      <small>{slot === props.daySlot ? '计划外任务' : '计划 ' + displayDate(slot.plannedOn)}{' · '}
        {slot.direction || '待定方向'} · {slot.platforms.map(p => PLATFORMS[p].name).join('、')}</small>
      {slot.workItemId
        ? <PublishPanel {...props} initialPlatform={initialPlatform} slot={slot} workItemId={slot.workItemId} />
        : props.publicationId !== undefined ? <p role="alert">这条发布记录不可用。</p>
        : props.readOnly ? <p>尚未开始，订阅后可以创建作品。</p> : <div className={s.row}>
          <p>还没开始。先选题、写稿，保存后再模拟发布。</p>
          <button type="button" className={s.main} onClick={() => props.open('topics', slot.id)}>就做这条</button>
        </div>}
    </div>
  </dialog>;
}

function Schedule(props: LoopPageProps) {
  const { facts, slotId, open, view, scheduleDate } = props;
  const slots = planSlots(facts, view.platform);
  const directions = [...new Set(planSlots(facts, 'all').flatMap(row => row.direction ? [row.direction] : []))];
  const calendarEnabled = facts.calendarReady === true;
  const [picked, pick] = useState(calendarEnabled && scheduleDate ? null : slotId);
  const [initialPlatform, setInitialPlatform] = useState<PlatformId>();
  const choose = (id: string, platform?: PlatformId) => {
    setInitialPlatform(platform);
    pick(id);
  };
  const slot = slots.find(row => row.id === picked) ?? (picked === props.daySlot?.id ? props.daySlot : undefined);
  const [day, setDay] = useState(slot?.plannedOn ?? scheduleDate ?? facts.today);
  // Keep the editor alive when a refetch moves or removes its calendar cell.
  const [draft, editDraft] = useState<DraftEvent | null>(null);
  const picker = useRef<HTMLButtonElement>(null);
  const grid = useRef<HTMLElement>(null);
  const [weekly, setWeekly] = useState(false);
  const dates = calendar(day, weekly);
  const period = weekly ? '周' : '个月';
  const entries = calendarEntries(facts, view.platform, weekly);
  const empty = day === scheduleDate && !entries.some(entry => entry.date === day);
  const zone = facts.stage?.timeZone ?? 'UTC';
  const hours = weekly ? [null, ...Array.from({ length: 15 }, (_, index) => index + 8)] : [null];
  return <>
    {slot && <WorkDialog key={slot.id} {...props} publicationId={picked === slotId ? props.publicationId : undefined}
      slot={slot} initialPlatform={initialPlatform} close={() => pick(null)} />}
    {picked && !slot && <p role="status">
      {props.publicationId !== undefined ? '这条发布记录不可用。' : '这条安排已更改或不在当前平台，重新选一条吧。'}</p>}
    {draft && createPortal(<DraftDialog businessId={facts.businessId} day={draft.day} workItemId={draft.workItemId}
      readOnly={props.readOnly} close={saved => {
        editDraft(null);
        // A save can move the card after the dialog closes. The picker stays mounted.
        const card = saved ? null : grid.current?.querySelector<HTMLButtonElement>('[data-draft-target="' + CSS.escape(draft.targetId) + '"]');
        (card ?? picker.current)?.focus();
      }} />, document.body)}
    <DraftWindow ready={calendarEnabled} businessId={facts.businessId} days={dates} scope={view.platform}>{drafts => <>
    {empty && !drafts.some(d => d.day === day) && <p role="status">{monthDay(day)}没有安排</p>}
    {!slots.length && !drafts.length && <div className={s.row}>
      <p>这个平台还没有发布计划。</p>
      <button type="button" onClick={() => open('goals')}>去目标页</button>
    </div>}
    <section ref={grid} className={s.calendar} aria-label="发布排期表">
      <header className={s.toolbar}>
        <h2>{weekly ? monthDay(dates[0]!) + ' – ' + monthDay(dates[6]!) : day.slice(0, 4) + '年' + Number(day.slice(5, 7)) + '月'}</h2>
        <button className={s.arrow} type="button" aria-label={'上一' + period} onClick={() => setDay(shift(day, weekly, -1))}>
          <ChevronLeft size={16} /></button>
        <button className={s.arrow} type="button" aria-label={'下一' + period} onClick={() => setDay(shift(day, weekly, 1))}>
          <ChevronRight size={16} /></button>
        <button type="button" onClick={() => setDay(facts.today)}>今天</button>
        <DraftButton ready={calendarEnabled} picker={picker} businessId={facts.businessId} day={day}
          label={monthDay(day) + ' · 选作品'} readOnly={props.readOnly} />
        <div className={s.legend} aria-label="内容方向">
          {Array.from(new Set(slots.map(row => row.direction))).map(direction => {
            const color = directionColor(direction, directions);
            return <span key={direction ?? ''}>
              <i style={{ background: color.done, borderColor: color.border }} />{direction || '待定方向'}
            </span>;
          })}
        </div>
        <div className={s.legend} aria-label="发布状态">
          <span><i className={s.planned} />计划</span>
          {calendarEnabled && <span><i className={s.draft} />草案</span>}
          <span><i><Check size={12} /></i>已发布</span>
          <span><i className={s.planned}><Check size={12} /></i>模拟</span>
          <span className={s.warning}><TriangleAlert size={14} />要处理</span>
        </div>
        <span className={s.switch}>
          <button type="button" aria-pressed={!weekly} onClick={() => setWeekly(false)}>月</button>
          <button type="button" aria-pressed={weekly} onClick={() => setWeekly(true)}>周</button>
        </span>
      </header>
      <div className={s.days} data-week={weekly}>
        {weekly && <span />}
        {Array.from('一二三四五六日').map((d,i) => <span key={d}>周{d}
          {weekly && <time dateTime={dates[i]} aria-current={dates[i] === facts.today ? 'date' : undefined}>
            {monthDay(dates[i]!)}</time>}
        </span>)}
        {hours.map(hour => <Fragment key={hour ?? 'plan'}>
          {weekly && <span className={s.hour}>{hour === null ? '计划' : hour + ':00'}</span>}
          {dates.map(date => <div key={date} className={s.day} data-out={!weekly && date.slice(0, 7) !== day.slice(0, 7)}
            data-selected={date === scheduleDate} aria-current={date === facts.today ? 'date' : undefined}>
            {!weekly && <time dateTime={date}>{date.endsWith('-01') ? monthDay(date) : Number(date.slice(8))}</time>}
            {calendarEnabled && hour === null && <DraftButton ready={calendarEnabled} day={date} businessId={facts.businessId}
              label={'＋ ' + monthDay(date)} readOnly={props.readOnly} />}
            {drafts.filter(d => d.day === date && draftHour(d.time, weekly) === hour).map(d =>
              <DraftCard key={d.publicationId ?? d.targetId} event={d} open={editDraft}
                label={[d.status ? simulationLabels[d.status] : '草案', d.time, PLATFORMS[d.platform].name, d.title,
                  d.conflicts.length ? '时间待核' : ''].filter(Boolean).join(' · ')} />)}
            {entries.filter(entry => entry.date === date && entry.hour === hour).map(({ slot: row, targets, clock }) => {
                const status = priorityRow(targets)?.status ?? '计划';
                const done = status === '模拟成功' || status === '已发布';
                const warning = status === '结果待核' || status === '上次没成功';
                const color = directionColor(row.direction, directions);
                const title = [displayDate(date) + (clock ? ' ' + clock : ''),
                  targets.map(t => PLATFORMS[t.platform].name).join('、'), slotName(row), status].join(' · ');
                return <button type="button" className={s.chip} key={row.id + targets[0]!.platform}
                  aria-label={title} title={title}
                  style={{ background: status === '已发布' ? color.done : color.plan, color: warning ? '#9a4320' : color.text,
                    borderColor: warning ? '#b4532a' : color.border }}
                  data-planned={status === '计划' || status === '模拟已排' || status === '模拟成功'} aria-pressed={picked === row.id}
                  onClick={() => choose(row.id, priorityRow(targets)?.platform)}>
                  <span className={s.chipHeader}>
                    {done ? <Check size={14} /> : warning ? <TriangleAlert size={14} /> : null}
                    <b>{clock && clock + ' '}{status === '模拟成功' ? '模拟' : warning ? '要处理' : status}</b>
                    <span className={s.icons}>{targets.map(t => <PlatformIcon key={t.platform} platform={t.platform} size={13} />)}</span>
                  </span>
                  <span className={s.chipTitle}>{slotName(row)}</span>
                </button>;
              })}
          </div>)}
        </Fragment>)}
      </div>
    </section>
    <div className={s.compactList}>
      {entries.filter(entry => dates.includes(entry.date)).map(({ slot: row, targets, date, clock }) =>
        <button type="button" key={row.id + targets[0]!.platform} onClick={() => choose(row.id, priorityRow(targets)?.platform)}
          aria-pressed={row.id === picked}>
          <time dateTime={date}>{monthDay(date)} {clock}</time>{slotName(row)}
          <small>{priorityRow(targets)?.status}</small>
        </button>)}
    </div>
    </>}</DraftWindow>
    <small>计划日期只作提醒，不会自动发布。按{zone === 'Asia/Shanghai' ? '上海时间' : zone}显示。</small>
  </>;
}
