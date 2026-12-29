/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useEffect, useRef, useState } from 'react';
import { addDays, GROWTH_ERRORS, GROWTH_PLATFORMS, reviseWeeks, type GrowthPlatform } from '@repo/api/src/shared/growth';
import { transitionCommand, type StageOption, type TransitionCommand, type TransitionDetail } from '@repo/api/src/shared/growth';
import { trpc } from '@/trpc/client';
import { PLATFORMS } from '../platforms';
import { formatGoal as fmt } from './adjustment';
import { stamp } from './history-stats';
import { TransitionEditor } from './transition-editor';
import h from './history.module.css';
import s from './goals.module.css';

type Props = {
  actor: string; data: TransitionDetail; readOnly?: boolean; refreshing: boolean;
  open: (id: string, result?: string) => void; reload: () => void;
};
const labels = { keep: '保留基线', omit: '不设目标', custom: '自己修改', suggested: '采用建议' };
const existing = '另一处已开启下一阶段，请核对已保存的内容。';
const memory = new Map<string, TransitionCommand>();

function pending(key: string) {
  try {
    const parsed = transitionCommand.safeParse(JSON.parse(sessionStorage.getItem(key) ?? 'null'));
    if (parsed.success) return parsed.data;
  } catch { /* Private browsing may disable tab storage. */ }
  return memory.get(key);
}

function remember(key: string, command: TransitionCommand) {
  memory.set(key, command);
  try { sessionStorage.setItem(key, JSON.stringify(command)); } catch { /* The server still returns the next stage. */ }
}

function resolved(key: string, request: string) {
  if (memory.get(key)?.requestId === request) memory.delete(key);
  try {
    if (JSON.parse(sessionStorage.getItem(key) ?? 'null')?.requestId === request) sessionStorage.removeItem(key);
  } catch { /* No storage. */ }
}

function status(row: StageOption) {
  if (row.target === null) return '上段未设目标';
  if (row.actual === null) return '实绩未知';
  const gap = row.target - row.actual;
  return (row.complete ? '实绩 ' : '已知至少 ') + fmt(row.actual) + ' · ' +
    (gap <= 0 ? '已达标' : !row.complete ? '缺口待核' : '还差 ' + fmt(gap));
}

function Previous({ data }: Pick<Props, 'data'>) {
  const { previous } = data.transition;
  if (!previous) return null;
  if ('unavailable' in previous) return <p>开段时的依据已不可用。</p>;
  return <details><summary>开启本阶段时确认的小结</summary>
    <small>当时统计到 {stamp(previous.asOf, data.stage.timeZone)} · {previous.items === null ?
      '原计划依据已不可用' : '同时确认计划 ' + previous.items + ' 项'}</small>
    {GROWTH_PLATFORMS.map(k => {
      const row = previous.rows[k];
      if (!row) return null;
      return <p key={k}><b>{PLATFORMS[k].name}</b> · {'unavailable' in row ? '原依据已不可用' :
        <>{row.target !== null && <>上段目标 {fmt(row.target)} · </>}{status(row)} · {labels[row.mode]}
          {row.mode !== 'omit' && ' ' + fmt(row.total ?? (row.mode === 'suggested' ? row.suggested! : row.baseline!))}</>}</p>;
    })}
  </details>;
}

function Summary({ data }: Pick<Props, 'data'>) {
  const live = data.tries.filter(t => !t.sourceDeleted && !['withdrawn', 'rejected'].includes(t.state));
  const unverified = live.filter(t => !t.carriedOut || !t.outcome || t.outcome === 'insufficient' ||
    t.simulatedSource !== false || t.simulatedResult !== false);
  const simulated = data.publications.filter(p => p.simulated && p.state === 'published');
  return <div className={h.recap}>
    <h3>第 {data.stage.number} 阶段小结</h3>
    <p>已读到 {data.posts.length} 条真实帖子。本阶段各平台合计，按帖子逐条统计。{simulated.length > 0 && <>另有 {simulated.length} 条模拟发布不计入实绩。</>}
      {live.length ? '记录了 ' + live.length + ' 次试验，其中 ' + unverified.length + ' 次待验证。' : '还没有可核对的试验。'}</p>
    {unverified.map(t => <small key={t.id}>{PLATFORMS[t.platform].name} · {t.change} ·
      {t.simulatedSource || t.simulatedResult ? ' 只有模拟记录' : ' 暂缺有效结果'}</small>)}
    {!data.posts.length && <small>缺少真实样本，暂时无法判断哪些做法有效。</small>}
  </div>;
}

function Preview({ command, data }: { command: TransitionCommand; data: TransitionDetail }) {
  return <section className={h.recap} aria-label="确认前预览">
    <h3>第 {command.number} 阶段 · 确认前预览</h3>
    <p>{command.startsOn} 至 {addDays(command.startsOn, 27)}（{command.timeZone}）</p>
    <small>依据第 {data.stage.number} 阶段的目标和实绩，统计到 {stamp(data.asOf, command.timeZone)}。</small>
    {GROWTH_PLATFORMS.map(k => {
      const pick = command.choices[k];
      const row = data.transition.options[k];
      if (!pick || !row) return null;
      const total = pick.mode === 'custom' ? pick.total : pick.mode === 'suggested' ? row.suggested : row.baseline;
      return <div key={k}><b>{PLATFORMS[k].name}</b> · {labels[pick.mode]}
        {pick.mode !== 'omit' && total && <> · {fmt(total)} 次{k === 'x' ? '展示' : '播放'}
          <small>第 1 至 4 周　{reviseWeeks([0,0,0,0], total, 1).map(fmt).join(' / ')}</small>
          {command.number === 2 && <Forecast total={total} platform={k} />}</>}
        {pick.mode === 'suggested' && <small>按最近 {row.sample} 条普通帖的中位数 {fmt(row.typical!)} 估算。
          {row.outliers > 0 && '已排除爆款。'}</small>}
        {pick.mode !== 'suggested' && row.suggested && <small>未采用建议 {fmt(row.suggested)}</small>}
      </div>;
    })}
    {command.plan ? <><b>同时加入 {command.plan.length} 项新计划</b>
      {command.plan.map((x,i) => <p key={i}>{x.plannedOn} · {x.platforms.map(k => PLATFORMS[k].name).join('、')} · {x.title}</p>)}
      <small>日期只作提醒，不会自动发布。</small></> : <p>只设目标，新计划 0 项。旧选题、试验和排期留在原阶段。</p>}
  </section>;
}

function Forecast({ total, platform }: { total: number; platform: GrowthPlatform }) {
  const estimates = [1.35, 1.6 * 3, 2 * 6].map(factor => {
    const raw = total * factor / 1.15;
    const step = raw < 1000 ? 20 : raw < 20000 ? 100 : 1000;
    return fmt(Math.round(raw / step) * step);
  });
  return <small>第 3 至 5 段预测{platform === 'x' ? '展示' : '播放'}　{estimates.join(' / ')}（未排入计划）</small>;
}

export function StageTransition({ actor, data, readOnly, refreshing, open, reload }: Props) {
  const { stage, businessId, transition: { nextId, nextRequest, previewHash, options } } = data;
  const key = ['growth-next',actor,businessId,stage.id,stage.number+1].join(':');
  const [editing, edit] = useState(false);
  const [review, preview] = useState<TransitionCommand>();
  const [unknown, check] = useState(() => {
    const request = pending(key);
    return request?.businessId === businessId && request.stageId === stage.id && request.number === stage.number + 1 ? request : undefined;
  });
  const [retry, allowRetry] = useState(false);
  const [error, warn] = useState('');
  const utils = trpc.useUtils();
  const save = trpc.growth.transitionConfirm.useMutation({ retry: false });
  const busy = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useEffect(() => {
    if (unknown && nextId) resolved(key, unknown.requestId);
  }, [unknown, nextId, key]);

  function refresh() {
    void utils.growth.stageList.invalidate({ businessId });
    void utils.growth.summary.invalidate({ businessId });
    void utils.growth.transitionDetail.invalidate({ businessId, stageId: stage.id });
  }

  async function verify(request: TransitionCommand) {
    if (busy.current) return;
    busy.current = true;
    warn('');
    try {
      const latest = await utils.client.growth.transitionDetail.query({ businessId, stageId: stage.id });
      if (!active.current) return;
      if (latest.transition.nextId) {
        resolved(key, request.requestId);
        open(latest.transition.nextId, latest.transition.nextRequest === request.requestId ? '已查到上次确认，下一阶段已开启。' : existing);
        refresh();
      } else if (latest.transition.previewHash !== request.previewHash) {
        resolved(key, request.requestId);
        check(undefined);
        refresh();
        warn('记录已更新，请核对最新阶段。');
      } else {
        allowRetry(true);
      }
    } catch { warn('暂时查不到确认结果，请稍后再查。'); }
    finally { busy.current = false; }
  }

  async function submit(request: TransitionCommand) {
    if (busy.current || refreshing || readOnly || request.previewHash !== previewHash ||
      request.businessId !== businessId || request.stageId !== stage.id || request.number !== stage.number + 1) return;
    busy.current = true;
    remember(key, request);
    warn('');
    try {
      const result = await save.mutateAsync(request);
      resolved(key, request.requestId);
      refresh();
      if (active.current) open(result.stageId, result.created ? '已确认小结，下一阶段已开启。' : existing);
    } catch (e) {
      const message = e instanceof Error ? e.message : '';
      if (GROWTH_ERRORS.some(x => x === message && x !== 'GROWTH_UNAVAILABLE')) {
        resolved(key, request.requestId);
        if (!active.current) return;
        check(undefined);
        preview(undefined);
        edit(false);
        warn(message === 'GROWTH_MEMBERSHIP_REQUIRED' ? '当前会员权限不可用，仍可回看历史。' :
          '日期、定位或记录可能已变化。请核对最新小结后重新预览。');
        reload();
      } else if (active.current) {
        check(request);
        allowRetry(false);
      }
    } finally { busy.current = false; }
  }

  function decline() {
    edit(false);
    preview(undefined);
    warn('');
  }

  const canEdit = !readOnly && previewHash && Object.keys(options).length > 0;
  const changed = review && review.previewHash !== previewHash;
  return <>
    <Previous data={data} />
    {stage.ended && <Summary data={data} />}
    {error && <p role="alert">{error}</p>}
    {nextId ? <div>{unknown && <p>{nextRequest === unknown.requestId ? '已查到上次确认。' : '下一阶段已存在，请核对已保存的内容。'}</p>}
      <button className={s.link} onClick={() => open(nextId)}>查看第 {stage.number + 1} 阶段</button></div> :
    unknown ? <div className={h.recap} role="status">
      <p>上次确认结果待查。请先核对，避免重复开段。</p>
      {retry && unknown.previewHash === previewHash && !readOnly ?
        <><Preview data={data} command={unknown} /><button className={h.primary} disabled={save.isPending || refreshing}
          onClick={() => void submit(unknown)}>按原内容重试</button></> :
        <button className={s.link} onClick={() => void verify(unknown)}>查询确认结果</button>}
    </div> :
    canEdit ? <section className={h.box} aria-label="开启下一阶段" onKeyDown={e => {
      if (e.key !== 'Escape' || e.repeat || save.isPending || !editing) return;
      e.preventDefault();
      if (review) preview(undefined);
      else decline();
    }}>
      {!editing ? <button className={h.primary} onClick={() => edit(true)}>准备第 {stage.number + 1} 阶段</button> :
        <><div hidden={!!review}>
          <TransitionEditor key={previewHash} data={data} preview={preview} refreshing={refreshing} />
        </div>
        {changed ? <p role="alert">小结依据有变化，请重新预览。</p> : review && <Preview data={data} command={review} />}
        <div className={h.actions}>
          {review && !changed && <button className={h.primary} disabled={save.isPending || refreshing}
            onClick={() => void submit(review)}>{save.isPending ? '正在确认…' : '确认并开启下一阶段'}</button>}
          {review && <button className={s.link} disabled={save.isPending} onClick={() => preview(undefined)}>返回修改</button>}
          <button className={s.link} disabled={save.isPending}
            onClick={decline}>暂不开启</button>
        </div></>}
    </section> : stage.ended && !readOnly && <small>{stage.number === 100 ? '已到第 100 阶段。' : '请先在定位画布核对平台与目标。'}</small>}
  </>;
}
