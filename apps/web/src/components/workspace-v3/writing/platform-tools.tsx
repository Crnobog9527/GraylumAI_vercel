/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { CanvasData, TargetReceipt } from '@repo/api/src/shared/growth';
import { PLATFORMS } from '../platforms';
import { command, keyOf, type Asset, type Outcome, type CanvasIO, type Detail, type Execute, type Target } from './platform-data';
import w from './writing.module.css';
import s from './platform.module.css';

export function Media({ detail, target, assets, update, picker }: {
  picker?: React.ReactNode; detail: Detail; target: Target; assets: Asset[]; update: (next: Asset[]) => void;
}) {
  const video = target.form === 'video';
  const ordered = (items: Asset[]) => update(items.map((v, i) => ({ ...v, order: i + 1 })));
  const assetName = (item: Asset) => {
    if (item.label) return item.label + (item.grant ? ' · 保存时授权' : '');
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
    {picker ?? (detail.media.length ? <div className={s.buttons}>
      {detail.media.map(({ asset }) => <button key={asset.id} disabled={assets.length >= 20 || assets.some(a => a.id === asset.id)}
        onClick={() => ordered(video ? [asset] : [...assets, asset])}>{video && assets.length ? '替换为' : '选择'} {assetName(asset)}</button>)}
    </div> : <small>暂无已授权的{video ? '成片' : '图片'}。可以先存草稿。</small>)}
  </div>;
}

const states = { pending: '等待结果', published: '模拟成功', failed: '明确失败', cancelled: '已取消', unknown: '结果待查' };

type ReceiptProps = {
  focus?: { publicationId?: string; platform: string };
  data: CanvasData; io: CanvasIO; readOnly: boolean; refreshing: boolean;
  decide: (r: TargetReceipt, event?: Outcome) => void;
};
type Lookup = Pick<TargetReceipt, 'publicationId' | 'platform'>;

export function Receipts({ generation, stale, ...props }: ReceiptProps & { generation: number; stale: boolean }) {
  // Only the user's choice survives a refresh. Discard the page, body and in-flight responses together.
  const [requested, request] = useState<Lookup>();
  const [all, showAll] = useState(false);
  if (stale) return <p role="status">请刷新画布后重新核对回执。</p>;
  return <ReceiptPage key={generation} {...props} focus={all ? undefined : props.focus}
    requested={requested} request={request} showAll={() => { request(undefined); showAll(true); }}/>;
}

function ReceiptPage({ data, io, decide, readOnly, refreshing, focus, requested, request, showAll }: ReceiptProps & {
  requested?: Lookup; request: (value?: Lookup) => void; showAll: () => void;
}) {
  const [page, setPage] = useState(data.receipts);
  const [result, show] = useState<TargetReceipt>();
  const current = refreshing ? undefined : result;
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const listed = page.attempts.find(row => row.publicationId === requested?.publicationId);
  const older = !focus?.publicationId && requested && !listed && page.more ? requested : undefined;
  const pinned = focus?.publicationId ?? older?.publicationId;
  const match = page.attempts.find(row => row.publicationId === pinned);
  const lookup = useEffectEvent((id: string) => { void load(id); });
  useEffect(() => {
    if (refreshing) return;
    if (requested && listed) lookup(requested.publicationId);
    else if (pinned && !match && page.more) lookup(pinned);
  }, [refreshing, requested, listed, pinned, match, page.more]);
  const detail = current && data.details.find(d => d.targetId === current.targetId);
  const hidden = detail && detail.selectedId === current?.versionId && !detail.content;
  const selected = match ?? (current?.publicationId === pinned ? current : undefined);
  const attempts = pinned === undefined ? page.attempts
    : selected && (older || focus?.platform === 'all' || focus?.platform === selected.platform) ? [selected] : [];
  async function load(publicationId?: string) {
    setBusy(true);
    setError(false);
    show(undefined);
    try {
      if (publicationId) {
        const row = await io.receipt({ ...keyOf(data), publicationId });
        // Historical receipts outlive their canvas targets. The server decides whether the body is readable.
        const target = data.view.targets.find(t => t.platform === row.platform);
        const platform = requested?.platform ?? focus?.platform;
        if (row.publicationId !== publicationId || row.workItemId !== data.workItemId ||
          (platform && platform !== 'all' && platform !== row.platform) ||
          (target && (target.targetId !== row.targetId || target.accountId !== row.accountId))) {
          throw Error('RECEIPT_UNAVAILABLE');
        }
        show(row);
      }
      else setPage(await io.attempts({ ...keyOf(data), prior: page.attempts[page.attempts.length - 1].publicationId }));
    } catch { setError(true); }
    finally { setBusy(false); }
  }
  return <div className={s.list}>
    <h3>模拟回执</h3>
    {pinned !== undefined ? <>
      <strong>{older ? '较早的回执' : '今日任务对应回执'}</strong>
      {!attempts.length && !error && <p role="status">{busy ? '正在核对回执…' : '这条发布记录不可用。'}</p>}
      {error && <button disabled={busy} onClick={() => load(pinned)}>重查回执</button>}
      <button disabled={busy} onClick={showAll}>查看全部回执</button>
    </> : !page.attempts.length && <p>尚未确认模拟提交。</p>}
    {refreshing && requested && <p role="status">画布刷新后将自动查回原结果。</p>}
    {error && <p role="alert">暂时无法查回。请再次查询，不要重新提交。</p>}
    {attempts.map(r => {
      const record = r.publicationId === current?.publicationId ? current : r;
      const pending = record.state === 'pending' || record.state === 'unknown';
      return <div className={s.block} key={record.publicationId}>
        <b>{PLATFORMS[record.platform].name} · 第 {record.batch} 批 · {pending && record.cancelRequestedAt
          ? '取消待确认' : record.kind === 'schedule' && record.state === 'pending' ? '模拟已排' : states[record.state]}</b>
        <p>{new Date(record.confirmedAt).toLocaleString('zh-CN')}</p>
        <button disabled={busy} onClick={() => request({ publicationId: r.publicationId, platform: r.platform })}>
          查回原结果
        </button>
        {current && record === current && <>
          {current.scheduledAt && <p>模拟排期　{current.localTime} · {current.zone}</p>}
          {!hidden && 'body' in current ? <article className={s.text}>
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
    {pinned === undefined && page.more && <button disabled={busy} onClick={() => { request(); void load(); }}>更早的回执</button>}
    {page !== data.receipts && <button disabled={busy} onClick={() => {
      request();
      setPage(data.receipts);
      show(undefined);
    }}>回到最新</button>}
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
