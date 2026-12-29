/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useRef, useState } from 'react';
import type { CanvasData, TargetReceipt } from '@repo/api/src/shared/growth';
import { PLATFORMS } from '../platforms';
import { command, keyOf, type Asset, type Outcome, type CanvasIO, type Detail, type Execute, type Target } from './platform-data';
import w from './writing.module.css';
import s from './platform.module.css';

export function Media({ detail, target, assets, update }: {
  detail: Detail; target: Target; assets: Asset[]; update: (next: Asset[]) => void;
}) {
  const video = target.form === 'video';
  const ordered = (items: Asset[]) => update(items.map((v, i) => ({ ...v, order: i + 1 })));
  const assetName = (item: Asset) => {
    const index = detail.media.findIndex(m => m.asset.id === item.id);
    const name = detail.media[index]?.name;
    if (!name) return (video ? '成片' : '图片') + ' ' + (index + 1);
    return detail.media.some((m, i) => i !== index && m.name === name) ? name + ' · ' + item.id.slice(0, 6) : name;
  };
  return <div className={s.list}>
    <p>{video ? '需要一份成片。脚本不能代替视频。' : '按选中顺序展示图片，最多 20 张。'}</p>
    {assets.map((v, i) => <div key={v.id} className={s.buttons}>
      <b tabIndex={-1}>{i + 1}. {assetName(v)}</b>
      {i > 0 && <button onClick={e => {
        e.currentTarget.parentElement?.querySelector('b')?.focus();
        const next = [...assets];
        next.splice(i, 1);
        next.splice(i - 1, 0, v);
        ordered(next);
      }}>上移</button>}
      <button onClick={() => ordered(assets.filter(a => a.id !== v.id))}>移除</button>
    </div>)}
    {detail.media.length ? <div className={s.buttons}>
      {detail.media.map(({ asset }) => <button key={asset.id} disabled={assets.length >= 20 || assets.some(a => a.id === asset.id)}
        onClick={() => ordered(video ? [asset] : [...assets, asset])}>{video && assets.length ? '替换为' : '选择'} {assetName(asset)}</button>)}
    </div> : <small>暂无已授权的{video ? '成片' : '图片'}。可以先存草稿。</small>}
  </div>;
}

const states = { pending: '等待结果', published: '模拟成功', failed: '明确失败', cancelled: '已取消', unknown: '结果待查' };

export function Receipts({ data, io, decide, readOnly }: {
  data: CanvasData; io: CanvasIO; readOnly: boolean; decide: (r: TargetReceipt, event?: Outcome) => void }) {
  const [page, setPage] = useState(data.receipts);
  const [current, show] = useState<TargetReceipt>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  async function load(publicationId?: string) {
    setBusy(true);
    setError(false);
    show(undefined);
    try {
      if (publicationId) show(await io.receipt({ ...keyOf(data), publicationId }));
      else setPage(await io.attempts({ ...keyOf(data), prior: page.attempts[page.attempts.length - 1].publicationId }));
    } catch { setError(true); }
    finally { setBusy(false); }
  }
  return <div className={s.list}>
    <h3>模拟回执</h3>
    {!page.attempts.length && <p>尚未确认模拟提交。</p>}
    {error && <p role="alert">暂时无法查回。请再次查询，不要重新提交。</p>}
    {page.attempts.map(r => {
      const record = r.publicationId === current?.publicationId ? current : r;
      const pending = record.state === 'pending' || record.state === 'unknown';
      return <div className={s.block} key={record.publicationId}>
        <b>{PLATFORMS[record.platform].name} · 第 {record.batch} 批 · {pending && record.cancelRequestedAt
          ? '取消待确认' : record.kind === 'schedule' && record.state === 'pending' ? '模拟已排' : states[record.state]}</b>
        <p>{new Date(record.confirmedAt).toLocaleString('zh-CN')}</p>
        <button disabled={busy} onClick={() => load(record.publicationId)}>查回原结果</button>
        {current && record === current && <>
          {current.scheduledAt && <p>模拟排期　{current.localTime} · {current.zone}</p>}
          {'body' in current ? <article className={s.text}>
            <b>{current.title}</b><p>{current.description}</p><p>{current.body}</p>
            <small>确认时附带 {current.assets.length} 份素材</small>
          </article> : <p>原稿来源不可用，仅显示结果。</p>}
          {!readOnly && pending && <fieldset disabled={busy} className={s.buttons}>
            <legend>仅本机模拟结果 · 不会真实发布</legend>
            <button onClick={() => decide(current, 'published')}>模拟成功</button>
            <button onClick={() => decide(current, 'failed')}>模拟失败</button>
            {current.state === 'pending' && <button onClick={() => decide(current, 'unknown')}>模拟结果未知</button>}
            {current.cancelRequestedAt && <button onClick={() => decide(current, 'cancelled')}>模拟取消成功</button>}
          </fieldset>}
          {!readOnly && pending && !current.cancelRequestedAt && <details><summary>申请取消模拟</summary>
            <p>取消结果明确前，版本仍锁定。</p><button onClick={() => decide(current)}>确认申请取消</button>
          </details>}
        </>}
      </div>;
    })}
    {page.more && <button disabled={busy} onClick={() => load()}>更早的回执</button>}
    {page !== data.receipts && <button onClick={() => { setPage(data.receipts); show(undefined); }}>回到最新</button>}
  </div>;
}

export function Derive({ data, index, execute, io }: { data: CanvasData; index: number; execute: Execute; io: CanvasIO }) {
  const d = data.details[index];
  const t = data.view.targets[index];
  const [title, setTitle] = useState(data.title);
  const [action, setAction] = useState<'copy' | 'angle' | 'split'>('copy');
  const [hash, setHash] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const child = { title: title.trim(), primary: t.platform, forms: { [t.platform]: t.form } };
  async function check() {
    setBusy(true);
    setError('');
    try { setHash((await io.preview({ businessId: data.businessId, ...child })).previewHash); }
    catch { setError('暂不能开作，请先核对账号定位和标题。'); }
    finally { setBusy(false); }
  }
  return <details className={s.block}><summary>复制、换角度或拆题</summary>
    <select aria-label="新作品来源" value={action} disabled={busy} onChange={e => {
      setAction(e.target.value as typeof action);
      setHash('');
    }}><option value="copy">复制选题</option><option value="angle">换角度</option><option value="split">拆成新选题</option></select>
    <label>新作品标题<input value={title} disabled={busy} onChange={e => { setTitle(e.target.value); setHash(''); }}/></label>
    {child.title.length > 160 && <p role="alert">新作品标题最多 160 字，请缩短后再核对。</p>}
    <p>只保留选题和来源关系。新作品需要独立起稿，不继承脚本、试验和发布确认。</p>
    {error && <p role="alert">{error}</p>}
    {hash && d.selectedId ? <button onClick={() => execute({ ...command(data), op: 'derive', action, child: { ...child, previewHash: hash },
      targetId: t.targetId, targetRevision: d.targetRevision, versionId: d.selectedId! }, '已另建作品。')}>确认另建 {PLATFORMS[t.platform].name} 作品</button>
      : <button disabled={busy || !child.title || child.title.length > 160} onClick={check}>核对新选题</button>}
  </details>;
}

export function Submit({ data, target, detail, execute }: { data: CanvasData; target: Target; detail: Detail; execute: Execute }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const v = detail.content;
  const pinned = target.confirmation;
  if (!pinned || !v) return null;
  return <>
    <button className={w.next} onClick={() => dialog.current?.showModal()}>核对模拟提交</button>
    <dialog className={s.dialog} ref={dialog} aria-label="核对模拟提交">
      <h3>{PLATFORMS[target.platform].name} · 第 {target.version} 版</h3>
      <article className={s.text}><b>{v.title}</b><p>{v.description}</p><p>{v.body}</p>
        {v.assets.map(a => <p key={a.id}>{a.order}. {detail.media.find(m => m.asset.id === a.id)?.name || '素材'} · 第 {a.version} 版</p>)}
      </article>
      <p>仅锁定这个平台的版本。模拟不会真的发布，结果未明时请查回，不能重复提交。</p>
      <div className={s.buttons}>
        <button onClick={() => dialog.current?.close()}>先不提交</button>
        <button className={w.next} onClick={() => {
          dialog.current?.close();
          execute({ ...command(data), ...pinned, op: 'confirm', confirmed: true, kind: 'submit' }, '已确认模拟提交，请查回结果。');
        }}>确认模拟提交</button>
      </div>
    </dialog>
  </>;
}
