/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { createContext, useContext, useEffect, useEffectEvent, useRef, useState } from 'react';
import { AlertCircle, ArrowUpRight, Check, RotateCw } from 'lucide-react';
import {
  dayCommand, readDayList, dayReceipt, routeProgress, type DayCommand, type DayList, type DayTask,
} from '@repo/api/src/shared/growth/dayTasks';
import { statusOf } from '@/trpc/read-retry';
import { temporaryFailure } from '../account-reads';
import type { LoopPageProps } from '../loop-page';
import type { PlatformScope } from '../workspace-types';
import { PlatformIcon } from '../platform-icon';
import { displayDate, monthDay } from '../display-date';
import s from './today.module.css';

const platform = { instagram: 'Instagram', youtube: 'YouTube', tiktok: 'TikTok', x: 'X' };
export const dayAction = { start: '接手选题', final: '定稿', schedule: '确认排期', publish: '核对发布', review: '做复盘' };
const state = {
  time_pending: '已发布，时间待核',
  open: '待处理', failed: '发布失败', paused: '改版暂停', unknown: '结果待查', await_review: '已发待复盘', done: '已完成',
};
const reason = {
  no_date: '没有设置提醒', imminent: '即将提醒', steps: '剩余步骤较多', soon: '三天内提醒', later: '距提醒日超过三天',
};
const levels = ['P0', 'P1', 'P2'] as const;
function explain(item: DayTask, today: string) {
  if (item.reason !== 'imminent' || !item.dueOn) return reason[item.reason];
  return item.dueOn < today ? '已过提醒日' : item.dueOn === today ? '今天提醒' : '明天提醒';
}
type Api = ({ read: (offset: number) => Promise<unknown> } | { list: () => Promise<DayList> }) & {
  apply: (request: DayCommand) => Promise<unknown>;
  receipt: (requestId: string) => Promise<unknown>;
};
type Props = {
  actorId: string;
  businessId: string;
  scope: PlatformScope;
  readOnly: boolean;
  api: Api;
  open: (item: DayTask) => void;
  route: Parameters<typeof routeProgress>[0];
};

export function Today(props: Props) {
  return <TodayList key={[props.actorId, props.businessId, props.readOnly].join('/')} {...props} />;
}

type Input = Pick<Props, 'actorId' | 'businessId' | 'readOnly' | 'api'> & { refresh?: number };
function useTasks({ actorId, businessId, readOnly, api, refresh }: Input) {
  const [{ data, stale, interrupted }, setList] = useState<{
    data?: DayList; stale: boolean; interrupted?: { snapshot?: DayList };
  }>({ stale: false });
  const [busy, setBusy] = useState(true);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [message, setMessage] = useState('');
  const request = useRef<string | null>(null);
  const lock = useRef(false);
  const key = 'today/' + actorId + '/' + businessId;
  const mounted = useRef(false);
  const pendingRefresh = useRef(false);

  async function update(edit?: { item: DayTask; level: DayTask['manual'] }, viewLatest = false) {
    if (lock.current) {
      if (!edit) pendingRefresh.current = true;
      return;
    }
    lock.current = true;
    setBusy(true);
    setMessage('');
    setUnconfirmed(false);
    const service = api;
    const load = async () => {
      const list = 'list' in service ? await service.list() : await readDayList(offset => service.read(offset));
      if (list.businessId !== businessId || list.global[0] !== list.selected[0]) throw new Error('scope');
      return list;
    };
    const remember = (id: string | null) => {
      request.current = id;
      try {
        if (id) sessionStorage.setItem(key, id);
        else sessionStorage.removeItem(key);
      } catch { /* Keep the original request in this view when storage is unavailable. */ }
    };
    let snapshot: DayList | undefined;
    let writing = false;
    const accept = (data: DayList) => setList({ data, stale: false });
    try {
      const before = edit && data ? data : await load();
      if (!mounted.current) return;
      snapshot = before;
      if (viewLatest) {
        remember(null);
        setMessage('已重新读取清单。上次操作结果未知，请以最新记录为准。');
        accept(before);
        return;
      }
      if (readOnly) {
        accept(before);
        return;
      }
      if (request.current) {
        // A navigation can abort a background sync before it reaches the server.
        // Only that operation can safely be replaced by a fresh sync without a receipt.
        const sync = request.current.startsWith('sync:');
        const result = await service.receipt(sync ? request.current.slice(5) : request.current);
        if (!mounted.current) return;
        if (!result && !sync) {
          accept(before);
          setUnconfirmed(true);
          setMessage('还没查到这次操作的结果，请稍后再核对。');
          return;
        }
        if (result) dayReceipt.parse(result);
        remember(null);
        // The receipt settles the previous command only. Sync new facts, never repeat an edit.
        edit = undefined;
      }
      {
        const basis = { businessId, requestId: crypto.randomUUID(), day: before.day, zone: before.zone };
        const payload = dayCommand.parse(edit
          ? { ...basis, op: 'priority', taskKey: edit.item.taskKey, revision: edit.item.revision, level: edit.level }
          : { ...basis, op: 'sync' });
        writing = true;
        remember(payload.op === 'sync' ? 'sync:' + payload.requestId : payload.requestId);
        const receipt = dayReceipt.parse(await service.apply(payload));
        if (!mounted.current) return;
        if (receipt.op !== payload.op || receipt.day !== payload.day) throw new Error('receipt');
        remember(null);
      }
      const after = await load();
      if (mounted.current) accept(after);
    } catch (error) {
      if (!mounted.current) return;
      const refused = error instanceof Error && (
        /^GROWTH_(VERSION_CONFLICT|NOT_FOUND|OFF|MEMBERSHIP_REQUIRED|INPUT_INVALID|REQUEST_REUSED)$/.test(error.message)
        || error.message === 'REPORT_MEMBERSHIP_REQUIRED'
      );
      if (refused) remember(null);
      // Even if a later step fails, the first read may already have withdrawn the open task.
      const status = statusOf(error);
      const temporary = !refused && (temporaryFailure(error) || status === 408)
        && !(error instanceof Error && error.message === 'scope');
      const conflict = error instanceof Error && error.message === 'GROWTH_VERSION_CONFLICT'
        && (status === 409 || (writing && status === undefined));
      const interrupted = temporary || conflict ? { snapshot } : undefined;
      // Keep a readable snapshot if sync failed. Never reuse it on a denied read or revoked source.
      const keep = writing && snapshot && (request.current || (error instanceof Error &&
        ['GROWTH_VERSION_CONFLICT', 'GROWTH_MEMBERSHIP_REQUIRED', 'REPORT_MEMBERSHIP_REQUIRED'].includes(error.message)));
      setList({ data: keep ? snapshot : undefined, stale: !!keep, interrupted });
      setMessage(request.current ? '这次操作的结果还没确认，请先核对。'
        : keep ? '暂时无法同步，当前清单只读，请刷新。' : '任务已变化或暂时无法读取，请刷新。');
    } finally {
      lock.current = false;
      if (mounted.current && pendingRefresh.current) {
        pendingRefresh.current = false;
        void update();
      } else if (mounted.current) setBusy(false);
    }
  }

  const initialise = useEffectEvent(() => { void update(); });
  useEffect(() => {
    mounted.current = true;
    try { request.current = sessionStorage.getItem(key); } catch { /* no saved request */ }
    initialise();
    return () => { mounted.current = false; };
    // Actor, brand and write access remount this view. Platform changes only filter the full list.
  }, [key, refresh]);
  return { data, busy, message, stale, interrupted, unconfirmed, pending: !!request.current, update };
}

export const DayContext = createContext<ReturnType<typeof useTasks> | null>(null);

export function DayProvider({ children, ...input }: Input & { children: React.ReactNode }) {
  const model = useTasks(input);
  return <DayContext.Provider value={model}>{children}</DayContext.Provider>;
}

export function openDayTask(page: LoopPageProps, task: DayTask) {
  const scope = task.platforms.length === 1 ? task.platforms[0] : page.view.platform;
  const slot = task.slotId || 'work-' + task.workId;
  if (task.node === 'start' && !task.workId) return page.open('topics', slot, scope);
  if (task.node === 'review') return page.open('review', slot, scope, null, undefined, task.publicationId ?? '');
  const receipt = task.node === 'publish' || task.node === 'schedule';
  // A brand with platform drafts can still have older simulated publications.
  if (receipt && !(task.simulated && task.canvasReceipt && page.facts.independentWorks)) {
    return page.open('schedule', slot, scope, null, undefined, task.publicationId ?? undefined);
  }
  page.open('works', slot, scope, null, receipt ? 'receipt' : 'draft', receipt ? task.publicationId ?? undefined : undefined);
}

export function dayScope(data: DayList | undefined, scope: PlatformScope) {
  const rows = data?.tasks.filter(t => scope === 'all' || t.platforms.includes(scope)) ?? [];
  const real = rows.filter(t => !t.simulated);
  const done = real.filter(t => t.status === 'done').length;
  const sims = rows.filter(t => t.simulated);
  return { rows, real, done, sims };
}

function TodayList(props: Props) {
  const model = useTasks(props);
  return <TodayView {...props} model={model} />;
}

export function WorkspaceToday({ page, route }: { page: LoopPageProps; route: Props['route'] }) {
  const model = useContext(DayContext);
  return model && <TodayView model={model} scope={page.view.platform} readOnly={!!page.readOnly}
    open={item => openDayTask(page, item)} route={route} />;
}

function TodayView({ scope, readOnly, open, route, model }: Pick<Props, 'scope' | 'readOnly' | 'open' | 'route'> &
  { model: ReturnType<typeof useTasks> }) {
  const [expanded, setExpanded] = useState(false);
  const { data, busy, message, stale, unconfirmed, pending, update } = model;
  const { rows, real, done, sims } = dayScope(data, scope);
  const progress = routeProgress(route);
  const shown = expanded ? rows : rows.slice(0, 3);
  return <section className={s.today} aria-label="今日任务" aria-busy={busy}>
    <header>
      <h3>今日任务</h3>
      {data && <small>{displayDate(data.day)} · {data.zone === 'Asia/Shanghai' ? '上海时间' : data.zone}</small>}
      <button className={s.refresh} onClick={() => void update()} disabled={busy}>
        <RotateCw size={14} />{busy ? '读取中' : pending && !readOnly ? '核对结果' : '刷新'}
      </button>
    </header>
    {message && <p role="status">{message}</p>}
    {unconfirmed && <button onClick={() => void update(undefined, true)}>返回查看最新清单</button>}
    {data && <>
      <div className={s.summary}>
        <span>全部平台已完成 <b>{data.global[1]} / {data.global[0]}</b></span>
        {scope !== 'all' && <span>{platform[scope]} 已完成 <b>{done} / {real.length}</b></span>}
        {sims.length > 0 && <span>{scope !== 'all' && platform[scope] + ' '}模拟已完成 <b>{sims.filter(t => t.status === 'done').length} / {sims.length}</b></span>}
      </div>
      {progress && <p className={s.route}>全部平台阶段路线 · {progress.denominator} 项
        <progress max="100" value={progress.percent} aria-label="阶段路线" />{progress.percent}%</p>}
      {!rows.length && <p>{!data.recorded ? '今天还没有任务记录。' : '今天没有待办。'}</p>}
      <ol>{shown.map(t => {
        const warning = t.status === 'failed' || t.status === 'paused';
        const finished = t.status === 'done';
        const pendingTime = t.status === 'time_pending';
        const title = t.label || dayAction[t.node] + ' · ' + t.platforms.map(p => platform[p]).join('、');
        return <li key={t.taskKey} data-alert={warning} data-finished={finished}>
          <div className={s.info}>
            <div className={s.meta}>
              {warning ? <AlertCircle size={14} /> : finished && <Check size={14} />}
              <strong>{state[t.status]}</strong>
              {t.simulated && <span className={s.sim}>模拟</span>}
              {t.platforms.map(p => <span key={p}><PlatformIcon platform={p} size={13} />{platform[p]}</span>)}
            </div>
            <h4>{title}</h4>
            <small data-urgent={!finished && !pendingTime && !t.manual && t.auto === 'P0'}>
              {finished ? dayAction[t.node] + ' · ' + new Intl.DateTimeFormat('zh-CN', {
              timeZone: data.zone, hour: '2-digit', minute: '2-digit',
            }).format(new Date(t.occurredAt!)) : pendingTime ? '平台已确认发布，等待核对发布时间' : <>
              {t.dueOn && monthDay(t.dueOn) + ' · '}自动 {t.auto} · {explain(t, data.day)}
              {t.reason === 'steps' && '，还剩 ' + t.remaining + ' 步'}
            </>}</small>
          </div>
          <div className={s.actions}>
            {!finished && (readOnly || stale ?
              <small data-urgent={!pendingTime && t.manual === 'P0'}>{t.manual ? '手动 ' + t.manual : '自动 ' + t.auto}</small> :
              <select data-urgent={!pendingTime && t.manual === 'P0'} aria-label={title + '优先级'}
                disabled={busy || pending} value={t.manual ?? ''}
                onChange={e => {
                  const level = levels.find(l => l === e.target.value) ?? null;
                  void update({ item: t, level });
                }}>
                <option value="">{t.manual ? '恢复自动' : '自动 ' + t.auto}</option>
                {levels.map(l => <option key={l} value={l}>手动 {l}</option>)}
              </select>)}
            <button disabled={busy || stale || (pending && !readOnly)} onClick={() => open(t)}>
              {finished || pendingTime ? '查看记录' : t.status === 'unknown' ? '查回结果' : warning ? '查看原因' : dayAction[t.node]}
              <ArrowUpRight size={14} />
            </button>
          </div>
        </li>;
      })}</ol>
      {rows.length > 3 && <button className={s.more} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? '收起' : '查看全部 ' + rows.length + ' 项' + (sims.length ? '（含模拟 ' + sims.length + ' 项）' : '')}
      </button>}
    </>}
  </section>;
}
