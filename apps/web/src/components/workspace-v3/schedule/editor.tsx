/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useRef, useState } from 'react';
import type { ScheduleChange, ScheduleData, ScheduleProposal, ScheduleRow, ScheduleWall } from '@repo/api/src/shared/growth';
import { trpc } from '@/trpc/client';
import { PLATFORMS } from '../platforms';
import { PlatformIcon } from '../platform-icon';
import { CopyFields, Notices, ReviewRow, TimeFields, stamp } from './fields';
import { FrozenReceipt, recoveryKey, Simulation } from './simulation';
import { wallValue } from './time';
import css from './schedule.module.css';

type Props = {
  businessId: string; workItemId: string; data: ScheduleData; day: string; readOnly?: boolean; unavailable?: boolean;
  onResult: () => void; close: () => void; refresh: () => void;
};
type Review = { proposal: ScheduleProposal; previewHash: string; rows: ScheduleRow[]; requestId: string };
const changed = { version: '平台版本', assets: '素材清单或权限', binding: '账号定位', sources: '共用来源', zone: '时区或时差' };
const errors: Record<string, string> = {
  GROWTH_VERSION_CONFLICT: '稿件、草案或日期已变化，请重新读取后再调整。',
  GROWTH_TARGET_PUBLISHED: '已有发布或待核任务，不能覆盖。',
  GROWTH_POSITIONING_REQUIRED: '请先核对账号定位。',
  GROWTH_INPUT_INVALID: '请核对日期、时间和文案长度。',
  GROWTH_MEMBERSHIP_REQUIRED: '会员已到期，仍可查看已存草案。',
  GROWTH_NOT_FOUND: '作品或所选平台已不可用。',
  GROWTH_OFF: '草案功能暂未开放。',
};
function savedRequest(key: string) {
  try { return sessionStorage.getItem(key); } catch { return null; }
}

function initial(row: ScheduleRow, zone: string, day: string): ScheduleChange {
  const old = row.oldSchedule;
  const schedule = !row.active ? wallValue(zone, day, null)
    : row.oldZone === zone ? old : wallValue(zone, old.day, old.time);
  return { targetId: row.targetId, token: row.token, revision: row.revision, adopt: false, action: 'save',
    schedule, overrides: row.oldOverrides };
}

// Carry only local edits across a refresh. Untouched fields always come from the newest authorized read.
function rebase(edit: ScheduleChange, previous: ScheduleChange, current: ScheduleChange, zone: string, zoneChanged: boolean) {
  let edited = false;
  const overrides = { ...current.overrides };
  for (const key of ['title','description'] as const) {
    const value = edit.overrides[key];
    if (value === previous.overrides[key]) continue;
    edited = true;
    if (value === undefined) delete overrides[key];
    else overrides[key] = value;
  }
  const local = edit.schedule!;
  const schedule = local.day === previous.schedule!.day && local.time === previous.schedule!.time &&
    local.offset === previous.schedule!.offset ? current.schedule
    : zoneChanged ? wallValue(zone, local.day, local.time) : local;
  return { change: { ...current, schedule, overrides }, edited: edited || schedule !== current.schedule };
}

export function DraftEditor({ businessId, workItemId, data, day, readOnly, close, refresh, unavailable, onResult }: Props) {
  const { rows, zone, today } = data;
  const key = 'schedule-draft:' + businessId + ':' + workItemId;
  const [simulating, setSimulating] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [pending, setPending] = useState(() => savedRequest(key));
  const [selected, select] = useState<string[]>([]);
  const [common, setCommon] = useState<ScheduleWall>(wallValue(zone, day, null));
  const [basis, setBasis] = useState(data);
  const [revised, setRevised] = useState<Record<string,string>>({});
  const [changes, setChanges] = useState<Record<string, ScheduleChange>>(() =>
    Object.fromEntries(rows.map(r => [r.targetId, initial(r, zone, day)])));
  const [review, setReview] = useState<Review | null>(null);
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);
  const guard = useRef(false);
  const utils = trpc.useUtils();
  const preview = trpc.growth.schedulePreview.useMutation({ retry: false });
  const save = trpc.growth.scheduleSave.useMutation({ retry: false });
  const chosen = selected.map(id => changes[id]!).map(c => c.action === 'save' ? c : { ...c, schedule: null, overrides: {} });
  const valid = (s: ScheduleWall) => !s.time || s.offset !== null;
  const needsReview = chosen.some(c => c.action === 'save' && !c.adopt &&
    (revised[c.targetId] || rows.find(r => r.targetId === c.targetId)?.stale));
  const blocked = needsReview || chosen.some(c => c.action === 'save' && !valid(c.schedule!));
  const update = (next: ScheduleChange) => setChanges(old => ({ ...old, [next.targetId]: next }));
  const run = async (fn: () => Promise<void>) => {
    if (guard.current) return;
    guard.current = true;
    setBusy(true);
    setIssue('');
    try { await fn(); }
    catch (err) {
      const known = err instanceof Error && Object.hasOwn(errors, err.message) && errors[err.message];
      setIssue(known || '暂时无法核实结果，请稍后再查。');
    } finally { guard.current = false; setBusy(false); }
  };
  const check = () => run(async () => {
    const proposal = { businessId, workItemId, zone, today, manifestRevision: rows[0]!.manifestRevision, changes: chosen };
    const result = await preview.mutateAsync(proposal);
    setReview({ ...result, proposal, requestId: crypto.randomUUID() });
  });
  function forget(id: string) {
    if (savedRequest(key) === id) sessionStorage.removeItem(key);
    setPending(null);
  }
  function finish(id: string) {
    forget(id);
    void utils.growth.scheduleRead.invalidate();
    close();
  }
  const commit = (reviewed: Review) => run(async () => {
    const { proposal, requestId, previewHash } = reviewed;
    if (savedRequest(key) && savedRequest(key) !== requestId) {
      setPending(savedRequest(key));
      return;
    }
    try { sessionStorage.setItem(key, requestId); }
    catch { setIssue('浏览器无法记录请求号，本次没有提交。请允许本地存储后重试。'); return; }
    setUnconfirmed(false);
    setPending(requestId);
    try {
      const result = await save.mutateAsync({ ...proposal, requestId, previewHash });
      if (result.workItemId === workItemId) finish(requestId);
    } catch (err) {
      if (err instanceof Error && Object.hasOwn(errors, err.message)) {
        forget(requestId);
        setReview(null);
      }
      throw err;
    }
  });
  const lookup = (requestId: string) => run(async () => {
    const result = await utils.growth.scheduleReceipt.fetch({ businessId, workItemId, requestId }, { staleTime: 0, retry: false })
      .catch((err: unknown) => {
        if (err instanceof Error && err.message === 'GROWTH_NOT_FOUND') return null;
        throw err;
      });
    if (result?.workItemId === workItemId) finish(requestId);
    else {
      setUnconfirmed(true);
      setIssue('还没查到结果。可以稍后再查，也可以重新读取最新草案后手动编辑。');
    }
  });
  if (!pending && (basis.zone !== zone || basis.today !== today || Object.keys(changes).length !== rows.length ||
    rows.some(r => changes[r.targetId]?.token !== r.token || changes[r.targetId]?.revision !== r.revision))) {
    const next: Record<string, ScheduleChange> = {};
    const updates: Record<string,string> = {};
    const keep = selected.filter(id => rows.some(r => r.targetId === id && !r.locked && !r.missing.includes('position')));
    for (const row of rows) {
      const id = row.targetId;
      const edit = changes[id];
      const prior = basis.rows.find(r => r.targetId === id);
      const fresh = initial(row, zone, day);
      if (!edit || !prior || row.locked || row.missing.includes('position')) {
        next[id] = fresh;
      } else if (edit.token === row.token && edit.revision === row.revision && basis.zone === zone) {
        next[id] = edit;
        if (revised[id]) updates[id] = revised[id];
      } else {
        const merged = rebase(edit, initial(prior, basis.zone, day), fresh, zone, basis.zone !== zone);
        next[id] = merged.change;
        if (keep.includes(id) || revised[id] || merged.edited) {
          const differences = [
            prior.version !== row.version && '平台稿版本 ' + (prior.version ?? '—') + ' → ' + (row.version ?? '—'),
            prior.revision !== row.revision && (row.active ? '这份草案已在别处更新，最新内容见上方已存标题和简介' : '原草案已不再使用'),
            prior.manifestRevision !== row.manifestRevision && '平台清单',
            basis.zone !== zone && basis.zone + ' → ' + zone,
          ].filter(Boolean);
          updates[id] = '已变化 · ' + (differences.join('、') || '稿件依据') + '。已保留手填修改，请核对最新内容。';
        }
      }
    }
    if (basis.zone !== zone) setCommon(wallValue(zone, common.day, common.time));
    setBasis(data);
    setChanges(next);
    setRevised(updates);
    select(keep);
    setReview(null);
    setIssue(keep.length < selected.length ? '部分平台已移除或锁定，请核对剩余平台。' : '');
    return null;
  }
  if (simulating && !pending && !unavailable) {
    return <Simulation {...{ businessId, workItemId, data, readOnly, onResult }} back={() => setSimulating(false)} />;
  }
  return <>
    {pending ? <div className={css.card} role="status">
      <strong>上次保存结果待核</strong>
      <p>先按原请求查回，避免重复保存。</p>
      <button disabled={busy} onClick={() => lookup(pending)}>查保存结果</button>
      {unconfirmed && <button disabled={busy} onClick={() => { forget(pending); setReview(null); refresh(); }}>重新读取最新草案</button>}
      {review?.requestId === pending && <button disabled={busy} onClick={() => commit(review)}>按原请求重试</button>}
    </div> : review ? <>
      <h3 ref={el => el?.focus()} tabIndex={-1}>核对这次修改 · {zone}</h3>
      {review.rows.map(row => <ReviewRow key={row.targetId} row={row} />)}
      <footer className={css.actions}>
        <button disabled={busy} onClick={() => setReview(null)}>返回修改</button>
        <button disabled={busy} className={css.primary} onClick={() => commit(review)}>确认保存草案</button>
      </footer>
    </> : <>
      {!unavailable && rows.some(r => r.simulation &&
        (data.canSimulate || r.simulation.receipt || savedRequest(recoveryKey(businessId, workItemId, r.targetId)))) &&
        <div className={css.line}>
          <button disabled={busy || selected.length > 0} onClick={() => setSimulating(true)}>核对模拟排期</button>
          <span>{selected.length ? '请先保存或取消勾选' : '只核对已保存的草案，不会真实发布'}</span>
        </div>}
      {!readOnly && <fieldset className={css.bulk} disabled={busy}>
        <legend>统一时间 · {zone}</legend>
        <TimeFields zone={zone} value={common} update={setCommon} />
        <button disabled={!chosen.some(c => c.action === 'save') || !valid(common)} onClick={() => {
          for (const c of chosen) if (c.action === 'save') update({ ...c, schedule: common });
        }}>应用到勾选的平台</button>
      </fieldset>}
      {rows.map(row => {
        const id = row.targetId;
        const checked = selected.includes(id);
        const c = changes[id]!;
        const locked = readOnly || row.locked || row.missing.includes('position');
        const name = PLATFORMS[row.platform].name;
        return <fieldset key={id} disabled={busy} className={css.card} data-selected={checked}>
          <label className={css.line}>
            {!locked && <input type="checkbox" checked={checked} aria-label={name}
              onChange={() => select(old => checked ? old.filter(k => k !== id) : [...old, id])} />}
            <PlatformIcon platform={row.platform} size={16} /><strong>{name}</strong>
            <span>{row.active ? stamp(row.oldSchedule) : row.simulation?.receipt ? '' : '尚无草案'}</span>
          </label>
          {!unavailable && row.simulation?.receipt && <FrozenReceipt receipt={row.simulation.receipt} />}
          {row.locked && row.simulation?.receipt?.batch === row.batch ? <small>本批版本已锁定</small>
            : <Notices row={row} editing={checked && !locked} />}
          {row.active && <div><p>已存标题 · {row.oldOverrides.title === null ? '已清空' : row.oldOverrides.title ?? row.oldSource.title ?? '暂无'}
           </p><p>已存简介 · {row.oldOverrides.description === null ? '已清空' : row.oldOverrides.description ?? row.oldSource.description ?? '暂无'}</p></div>}
          {checked && !locked && <>
            {row.active && <label className={css.line}><input type="checkbox" checked={c.action === 'discard'}
              onChange={e => update({ ...c, action: e.target.checked ? 'discard' : 'save' })} />放弃这份草案，保留原稿和任务</label>}
            {c.action === 'save' && <>
              {(row.stale || revised[id]) && <div className={css.change}>
                {revised[id] && <p>{revised[id]}</p>}
                {row.stale && <>
                  <strong>已变化 · {row.changes.map(k => changed[k]).join('、') || '作品清单或稿件依据'}</strong>
                  <p>原依据 · {row.oldZone} · 第 {row.oldVersion ?? '—'} 版　当前 · {zone} · 第 {row.version ?? '—'} 版</p>
                </>}
                <p>当前平台稿 · {row.source.title || '暂无标题'}　{row.source.description || '暂无简介'}</p>
                <label className={css.line}><input type="checkbox" checked={c.adopt} onChange={e => update({ ...c, adopt: e.target.checked })} />
                  已核对时间、素材和稿件，改用当前依据并保留手填内容</label>
              </div>}
              <TimeFields zone={zone} value={c.schedule!} update={schedule => update({ ...c, schedule })} />
              <CopyFields row={row} value={c} update={update} />
            </>}
          </>}
        </fieldset>;
      })}
      {!readOnly && <footer className={css.actions}>
        <span>{needsReview ? '请先核对有变化的平台' : '仅保存勾选的平台，不会自动发布。'}</span>
        <button disabled={busy || !chosen.length || blocked} className={css.primary} onClick={check}>预览修改</button>
      </footer>}
    </>}
    {issue && <p role="alert">{issue} {!pending && <button disabled={busy} onClick={refresh}>重新读取</button>}</p>}
  </>;
}
