/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { addDays } from '@repo/api/src/shared/growth';
import type { ScheduleData } from '@repo/api/src/shared/growth';
import { trpc } from '@/trpc/client';
import { PLATFORMS } from '../platforms';
import type { PlatformScope } from '../workspace-types';
import { PlatformIcon } from '../platform-icon';
import { monthDay } from '../display-date';
import { DraftEditor } from './editor';
import { simulationLabels } from './simulation';
import { calendarEnabled } from './time';
import css from './schedule.module.css';

type Base = { businessId: string; day: string; workItemId?: string; readOnly?: boolean };
type Browse = { ready?: boolean; businessId: string; days: string[]; scope: PlatformScope; children: (events: ScheduleData['events']) => ReactNode };
const fresh = { gcTime: 0, retry: false, refetchOnMount: 'always', refetchOnWindowFocus: 'always' } as const;

export function DraftWindow(props: Browse) {
  return calendarEnabled && props.ready !== false ? <WindowQuery {...props} /> : props.children([]);
}
function WindowQuery({ businessId, days, scope, children }: Browse) {
  const { data, isError, error, refetch } = trpc.growth.scheduleRead.useQuery({
    businessId, simulation: true, from: days[0]!, to: addDays(days[days.length - 1]!, 1),
  }, fresh);
  return <>
    {isError && <small role="alert">草案待查 <button onClick={() => refetch()}>重试</button></small>}
    {children(isError && error?.data?.httpStatus && error.data.httpStatus < 500 ? [] : data?.events.filter(e => scope === 'all' || e.platform === scope) ?? [])}
  </>;
}

export type DraftEvent = ScheduleData['events'][number];

export function DraftCard({ label, event, open }: { label: string; event: DraftEvent; open: (event: DraftEvent) => void }) {
  return <button type="button" className={css.launch} title={label} aria-label={label} data-draft-target={event.targetId}
    onClick={() => open(event)}>
    <span className={css.caption}><PlatformIcon platform={event.platform} size={12} />
      {event.status ? simulationLabels[event.status] : '草案'} {event.time}{!!event.conflicts.length && ' ⚠'}</span>
    <span className={css.title}>{event.title}</span>
  </button>;
}

export function DraftButton({ label, picker, ...props }: Base & { label: string; picker?: RefObject<HTMLButtonElement | null> }) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  if (!calendarEnabled) return null;
  return <>
    <button type="button" ref={picker ?? opener} className={css.launch} title={label} aria-label={label} data-add={label.startsWith('＋')}
      onClick={() => setOpen(true)}>
      {label.startsWith('＋') ? '＋' : label}
    </button>
    {open && createPortal(<DraftDialog {...props} close={() => {
      setOpen(false);
      (picker ?? opener).current?.focus();
    }} />, document.body)}
  </>;
}

export function useDraftQuery({ businessId, workItemId, day }: Base, after?: string) {
  return trpc.growth.scheduleRead.useQuery({
    businessId, simulation: true, workItemId, from: day, to: addDays(day, 1), after,
  }, fresh);
}

export function DraftDialog({ businessId, workItemId, day, readOnly, close }: Base & { close: (saved?: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  // A newly locked work remounts its editor. Keep the receipt dialog open until the user leaves it.
  const utils = trpc.useUtils();
  const dirty = useRef(false);
  const onResult = () => {
    if (dialog.current?.open) dirty.current = true;
    else void utils.growth.summary.invalidate({ businessId });
  };
  const dismiss = (saved = false) => {
    dialog.current?.close();
    if (dirty.current) onResult();
    close(saved);
  };
  const [work, setWork] = useState(workItemId);
  const [pages, setPages] = useState<string[]>([]);
  const query = useDraftQuery({ businessId, workItemId: work, day }, pages.at(-1));
  const data = query.data;
  const title = data?.works.find(w => w.workItemId === work)?.title ?? data?.events.find(e => e.workItemId === work)?.title;
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const refresh = async () => {
    await query.refetch();
  };
  return <dialog ref={dialog} className={css.dialog} onCancel={e => { e.preventDefault(); dismiss(); }} aria-label="日历草案">
    <header><div><strong>日历草案</strong><span>{work ? title : monthDay(day) + ' · 选择作品'}</span></div>
      <button type="button" aria-label="关闭草案" onClick={() => dismiss()}><X size={18} /></button></header>
    <div className={css.body}>
      {query.isError && query.error?.message === 'GROWTH_NOT_FOUND' ? <p>当前作品暂无可用的平台目标，请先核对作品和平台稿。</p>
        : query.isError && !data ? <p role="alert">草案暂时无法读取，状态待查。<button onClick={refresh}>重试</button></p>
        : !data || !query.isFetchedAfterMount ? <p role="status">正在核对草案…</p>
        : !work ? <>
          {data.works.length === 0 && <p>暂时没有可准备的作品，请先保存平台稿。</p>}
          {data.works.map(w => <button className={css.work} key={w.workItemId} onClick={() => setWork(w.workItemId)}>
            {w.title}<small>{data.events.filter(e => e.workItemId === w.workItemId).map(e => PLATFORMS[e.platform].name).join(' · ')}</small>
          </button>)}
          <div className={css.line}>
            {!!pages.length && <button onClick={() => setPages(pages.slice(0, -1))}>上一页</button>}
            {data.next && <button onClick={() => setPages([...pages, data.next!])}>下一页</button>}
          </div>
        </> : !data.rows.length ? <p>当前作品没有可准备的平台。</p> : <>
          {!workItemId && <button className={css.back} onClick={() => setWork(undefined)}>返回作品列表</button>}
          {query.isError && <p role="alert">暂时无法刷新，输入已保留。<button onClick={refresh}>重试</button></p>}
          <DraftEditor key={work} workItemId={work} close={() => dismiss(true)} unavailable={query.isError}
            {...{ businessId, day, data, readOnly, refresh, onResult }} />
        </>}
    </div>
  </dialog>;
}

export function draftHour(time: string | null, weekly: boolean) {
  return weekly && time ? Math.max(8, Math.min(22, Number(time.slice(0, 2)))) : null;
}
