/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useRef, useState } from 'react';
import type { ScheduleData, ScheduleRow, TargetReceipt } from '@repo/api/src/shared/growth';
import { trpc } from '@/trpc/client';
import { PLATFORMS } from '../platforms';
import { PlatformIcon } from '../platform-icon';
import { Notices, stamp } from './fields';
import css from './schedule.module.css';

export const simulationLabels = {
  pending: '模拟已排', unknown: '模拟结果待核', cancelling: '模拟取消待核',
  published: '模拟成功', failed: '模拟未发', cancelled: '模拟已取消',
};

export function FrozenReceipt({ receipt }: { receipt: TargetReceipt }) {
  const label = simulationLabels[receipt.lockReason === 'cancelling' ? 'cancelling' : receipt.state];
  return <details>
    <summary>{label} · 第 {receipt.batch} 批 · 查看回执</summary>
    <p>{receipt.localTime?.replace('T', ' ')} · {receipt.zone}（{receipt.scheduledAt}）</p>
    {'body' in receipt ? <>
      <strong>{receipt.title}</strong>
      <p>{receipt.description || '无简介'}</p>
      <p>{receipt.body}</p>
      <small>确认时附带 {receipt.assets.length} 份素材</small>
    </> : <p>原稿来源已不可用。</p>}
  </details>;
}

export const recoveryKey = (business: string, work: string, target: string) =>
  ['calendar-confirm', business, work, target].join(':');

type Props = { businessId: string; workItemId: string; data: ScheduleData; readOnly?: boolean; onResult: () => void; back: () => void };
const focusHeading = (el: HTMLHeadingElement | null) => { el?.focus(); };
const version = (r: ScheduleRow) => {
  const preview = r.simulation?.preview;
  return [r.targetId, r.manifestRevision, r.batch, r.token, r.revision,
    preview?.targetRevision, preview?.selectedId, preview?.draftId].join(':');
};
const rejected = new Set(['GROWTH_VERSION_CONFLICT', 'GROWTH_TARGET_PUBLISHED', 'GROWTH_MEDIA_REQUIRED',
  'GROWTH_POSITIONING_REQUIRED', 'GROWTH_INPUT_INVALID', 'GROWTH_MEMBERSHIP_REQUIRED', 'GROWTH_NOT_FOUND', 'GROWTH_OFF']);

export function Simulation({ businessId, workItemId, data, readOnly, onResult, back }: Props) {
  const { rows, zone } = data;
  const key = (id: string) => recoveryKey(businessId, workItemId, id);
  const [pending, setPending] = useState<Record<string,string>>(() => {
    try {
      return Object.fromEntries(rows.map(r => [r.targetId, sessionStorage.getItem(key(r.targetId)) || '']));
    } catch { return {}; }
  });
  const [unresolved, setUnresolved] = useState<Record<string,string>>({});
  const [selection, select] = useState<string[]>([]);
  const [messages, setMessages] = useState<Record<string,string>>({});
  const [busy, setBusy] = useState(false);
  const guard = useRef(false);
  const utils = trpc.useUtils().growth;
  const confirm = trpc.growth.scheduleConfirm.useMutation({ retry: false });
  const available = (r: ScheduleRow) => !readOnly && data.canSimulate && r.simulation?.preview &&
    !pending[r.targetId] && !r.locked && !r.stale && r.active && !r.missing.length && !r.conflicts.length;
  const chosen = rows.filter(r => available(r) && selection.includes(version(r)));
  const changed = chosen.length !== selection.length;
  const say = (id: string, note: string) => setMessages(old => ({ ...old, [id]: note }));
  function finish(id: string, stored: string, message: string) {
    try {
      if (sessionStorage.getItem(key(id)) === stored) sessionStorage.removeItem(key(id));
    } catch {
      say(id, '本机请求记录暂时不可用，请刷新状态核对回执。');
      return;
    }
    setPending(old => ({ ...old, [id]: '' }));
    setUnresolved(old => ({ ...old, [id]: '' }));
    say(id, message);
  }
  async function submit(r: ScheduleRow, original?: string) {
    const { targetId, manifestRevision, revision, batch, token } = r;
    const { targetRevision, selectedId, draftId } = r.simulation!.preview!;
    // Store only request and version identifiers. Never pair a recovered ID with a new proposal.
    const requestId = original?.split('|')[0] ?? crypto.randomUUID();
    const record = requestId + '|' + version(r);
    try {
      const stored = sessionStorage.getItem(key(targetId));
      if (original ? stored !== original || original !== record : stored !== null) {
        setPending(old => ({ ...old, [targetId]: stored ?? '' }));
        say(targetId, '请求记录有变化，请重新核对。');
        return;
      }
      sessionStorage.setItem(key(targetId), record);
    } catch {
      say(targetId, '无法在此浏览器保存请求号，本次没有提交。');
      return;
    }
    setUnresolved(old => ({ ...old, [targetId]: '' }));
    setPending(old => ({ ...old, [targetId]: record }));
    say(targetId, '正在确认模拟…');
    try {
      await confirm.mutateAsync({ businessId, workItemId, targetId, requestId, manifestRevision, targetRevision,
        selectedId, batch, confirmed: true, schedule: { draftId, token, revision } });
      finish(targetId, record, '模拟已确认，请查看回执。');
    } catch (err) {
      if (err instanceof Error && rejected.has(err.message)) {
        finish(targetId, record, '本次未确认，请重新核对平台稿、时间和权限。');
      } else say(targetId, '尚未收到回执，请按原请求查回。');
    }
  }
  async function run(action?: () => Promise<unknown>) {
    if (guard.current) return;
    guard.current = true;
    setBusy(true);
    select([]);
    try {
      await action?.();
      onResult();
      await utils.scheduleRead.invalidate();
    } finally {
      guard.current = false;
      setBusy(false);
    }
  }
  const lookup = (targetId: string, record: string) => run(async () => {
    const requestId = record.split('|')[0]!;
    try {
      const receipt = await utils.scheduleResult.fetch({ businessId, workItemId, targetId, requestId }, { staleTime: 0, retry: false });
      if (receipt) finish(targetId, record, '已查回原请求。');
      else {
        setUnresolved(old => ({ ...old, [targetId]: record }));
        say(targetId, '暂未查到结果，仍在待核。');
      }
    } catch { say(targetId, '结果仍待核，请稍后再查。'); }
  });
  return <>
    <div>
      <h3 tabIndex={-1} ref={focusHeading}>核对模拟排期 · {zone}</h3>
      <p>仅使用已保存的草案。确认后锁定所选平台的版本，不会真实发布、扣费或计入实绩。</p>
    </div>
    {rows.map(row => {
      const { targetId: id, simulation } = row;
      const name = PLATFORMS[row.platform].name;
      const value = version(row);
      const checked = selection.includes(value);
      const preview = simulation?.preview;
      const record = pending[id];
      const retry = record && unresolved[id] === record && data.canSimulate && !readOnly;
      return <fieldset className={css.card} key={id} disabled={busy} data-selected={checked}>
        <label className={css.line}>
          {available(row) && <input type="checkbox" aria-label={'模拟排期 ' + name} checked={checked}
            onChange={() => select(checked ? selection.filter(v => v !== value) : [...selection, value])} />}
          <PlatformIcon platform={row.platform} size={16} /><strong>{name}</strong>
          {row.active && <span>{stamp(row.oldSchedule)}</span>}
        </label>
        {simulation?.receipt && <FrozenReceipt receipt={simulation.receipt} />}
        {record ? <div className={css.line}>
          <strong>确认结果待核</strong><button onClick={() => lookup(id, record)}>按原请求查回 {name}</button>
          {retry && (preview && record.endsWith('|' + value)
            ? <button onClick={() => run(() => submit(row, record))}>按原请求重试 {name}</button>
            : <>
              <p>原版已变化或无法核对，不能按新内容重发。重新读取不会取消原请求。</p>
              <button onClick={() => run(async () => finish(id, record, '请核对当前草案和回执。'))}>重新读取 {name} 草案</button>
            </>)}
        </div> : preview ? <>
          <small>平台稿第 {row.version} 版 · {preview.assets ? preview.assets + ' 份素材' : '纯文字'}</small>
          {(['title','description'] as const).map(field => <p key={field}>
            {field === 'title' ? '标题' : '简介'}（{row.overrides[field] === undefined ? '沿用' : '手填'}）　
            {row.overrides[field] === null ? '已清空' : row.overrides[field] ?? row.source[field]}
          </p>)}
          <details><summary>查看正文</summary><p>{preview.body}</p></details>
        </> : !row.active && !row.locked ? <small>请先保存日历草案。</small>
          : !row.locked && !row.missing.length && !row.conflicts.length ? <small>请先核对平台稿与共用稿。</small>
            : row.locked && simulation?.receipt?.batch === row.batch ? <small>本批版本已锁定</small> : <Notices row={row} />}
        {messages[id] && <p role="status">{messages[id]}</p>}
      </fieldset>;
    })}
    {changed && !busy && <p role="alert">已选平台有变化，请重新选择。<button onClick={() => select([])}>清除选择</button></p>}
    <footer className={css.actions}>
      <button disabled={busy} onClick={back}>返回草案</button>
      <button disabled={busy} onClick={() => run()}>刷新状态</button>
      {!readOnly && data.canSimulate && <button className={css.primary} disabled={busy || changed || !chosen.length}
        onClick={() => run(() => Promise.allSettled(chosen.map(r => submit(r))))}>确认模拟排期（{chosen.length}）</button>}
    </footer>
  </>;
}
