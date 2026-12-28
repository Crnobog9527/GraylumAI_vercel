/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { ArrowRight, Check, ChevronDown, LockKeyhole, RotateCcw } from 'lucide-react';
import type { BasisDetail, BasisDetailKey, PlatformHistory, PlatformHistoryKey, Preparation, WorkBasisCommand } from '@repo/api/src/shared/growth';
import type { Detail } from './platform-data';
import { PLATFORMS } from '../platforms';
import s from './work-basis.module.css';

type Target = Preparation['targets'][number];
type Comparison = NonNullable<Target['basisReview']>;
type Props = {
  businessId: string;
  initial: Preparation;
  current?: Detail[];
  openReview?: Ref<(targetId: string) => void>;
  onBusy?: (busy: boolean) => void;
  onDirty?: (dirty: boolean) => void;
  restore?: (past: PlatformHistory, undo: boolean) => void;
  readOnly: boolean;
  reload: () => Promise<Preparation>;
  history: (input: PlatformHistoryKey) => Promise<PlatformHistory>;
  compare: (input: BasisDetailKey) => Promise<BasisDetail>;
  save: (command: WorkBasisCommand) => Promise<unknown>;
};

const mode = { adapt: '适配平台', independent: '独立定位', follow: '沿用品牌' };
const form = { video: '视频', article: '文字', image_text: '图文' };
const status = {
  locked: '已锁定', position: '定位已变', draft: '草稿', unavailable: '来源不可用',
  media: '待补素材', script: '待生成脚本', ready: '已准备好',
};
const lock = {
  pending: '等待模拟结果', cancelling: '取消待确认', published: '已模拟发布', historical: '历史任务已锁定', unknown: '结果待查',
};
const label = (basis: Comparison['current']) => `${mode[basis.mode]} · 第 ${basis.revision} 版`;

function Changes({ detail, oldAvailable }: { detail?: BasisDetail; oldAvailable: boolean }) {
  if (!detail) return <p role="status">正在核对定位…</p>;
  if (!detail.changes.length) return <p>定位字段没有变化，请核对新版本的适用范围。</p>;
  return <table className={s.changes}>
    <thead><tr><th>调整项</th><th>原来</th><th>现在</th></tr></thead>
    <tbody>{detail.changes.map(({ field, before, after }, index) =>
      <tr key={index}><th scope="row">{field}</th><td>{oldAvailable ? before || '未填写' : '无法查看'}</td><td>{after || '未填写'}</td></tr>)}</tbody>
  </table>;
}

function unchanged(review: Comparison) {
  return review.reopen && review.current.bindingId === review.proposed?.bindingId;
}

export function reopenNotice(row?: Target, version = row?.version) {
  if (!row?.basisReview || !unchanged(row.basisReview)) return '';
  if (row.form === 'video') return '对话已删除。重开后将按当前定位模拟生成新脚本，请重新选择成片。';
  if (!version) return '对话已删除，定位未变。重开对话后可继续起稿。';
  return '对话已删除，第 ' + version + ' 版稿件仍保留。重开对话后可查看，素材权限会重新核对。';
}

function Recovery({ review }: { review: Pick<Comparison, 'reopen' | 'oldAvailable'> }) {
  if (review.reopen) return <p>原对话已删除。确认后将按新定位重开对话，不带入旧内容。</p>;
  if (!review.oldAvailable) return <p>原定位已删除或不可读，仅展示新定位。</p>;
  return null;
}

function ComparisonText({ review, detail }: { review: Comparison; detail?: BasisDetail }) {
  const { current, proposed } = review;
  if (unchanged(review)) return <p>定位未变，原对话已删除。{review.form === 'video'
    ? '重开对话后将按原定位模拟生成新脚本，请重新选择成片。'
    : '确认后只重开对话，不改写已保存的稿件，也不会恢复旧消息。'}</p>;
  if (!proposed) return <p>新定位还未定稿，请先到账号定位确认。</p>;
  return <>
    <div className={s.diff}>
      <span>原定位<strong>{review.oldAvailable ? label(current) : '无法查看'}</strong></span>
      <ArrowRight size={17} aria-hidden />
      <span>新定位<strong>{label(proposed)}</strong></span>
    </div>
    <Recovery review={review}/>
    <Changes detail={detail} oldAvailable={review.oldAvailable}/>
    {review.form === 'video' ? <p>将按新定位模拟生成脚本，不带入旧对话和素材。成片需要重新选择。</p>
      : review.selectedId && <p>{review.available ? '保留原文字，新稿需重新核对素材。' : '原稿不可读，请填写新正文。'}</p>}
    {review.version && <p>原稿第 {review.version} 版和已有回执不变，新草稿需要重新确认。</p>}
  </>;
}

export function WorkBasis(props: Props) {
  return <WorkPanel key={props.businessId + ':' + props.initial.workItemId} {...props}/>;
}

function WorkPanel({ businessId, initial, readOnly, reload, compare, save, history, onDirty, onBusy, restore, current, openReview }: Props) {
  const [view, setView] = useState(initial);
  const [expanded, setExpanded] = useState('');
  const [detail, setDetail] = useState<BasisDetail>();
  const sequence = useRef(0);
  // Unsaved input stays in this mounted work only. Never reuse a saved or server-supplied body as a draft.
  const [drafts, setDrafts] = useState<Record<string, { name: string; text: string }>>({});
  const [past, setPast] = useState<PlatformHistory>();
  const [reading, setReading] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [retry, setRetry] = useState<WorkBasisCommand>();
  const [stale, setStale] = useState(false);
  const inFlight = useRef(false);
  const blocked = busy || !!retry || stale;
  const panel = useRef<HTMLElement>(null);
  const [source, setSource] = useState(initial);
  if (source !== initial) {
    setSource(initial);
    setView(initial);
    setDetail(undefined);
    setExpanded('');
    setPast(undefined);
    setReading('');
    setStale(false);
  }
  useEffect(() => {
    onDirty?.(busy || !!retry || Object.values(drafts).some(d => !!d.text.trim()));
    onBusy?.(busy || !!retry);
  }, [busy, drafts, onDirty, onBusy, retry]);
  useEffect(() => {
    if (message && !busy) panel.current?.querySelector<HTMLElement>('[data-result]')?.focus();
  }, [message, busy]);

  async function select(id: string) {
    const token = ++sequence.current;
    setDetail(undefined);
    if (!id && expanded) panel.current?.querySelector<HTMLButtonElement>('[aria-expanded=true]')?.focus();
    const next = id === expanded ? '' : id;
    setExpanded(next);
    setReading('');
    setPast(undefined);
    setMessage('');
    const target = view.targets.find(t => t.targetId === next)?.basisReview;
    const previewHash = next === 'shared' ? view.sharedReview?.previewHash : target?.proposed && target.previewHash;
    if (!previewHash) return;
    try {
      const data = await compare({ businessId, workItemId: view.workItemId, targetId: target?.targetId ?? null, previewHash });
      if (token === sequence.current) setDetail(data);
    } catch {
      if (token !== sequence.current) return;
      setExpanded('');
      setStale(true);
      setMessage('定位可能已变化，暂时无法核对。请刷新状态。');
    }
  }

  useImperativeHandle(openReview, () => id => {
    if (!blocked && expanded !== id) void select(id);
  });

  async function showVersion(targetId: string, version: number) {
    const token = ++sequence.current;
    setExpanded('');
    setDetail(undefined);
    setPast(undefined);
    setMessage('');
    setReading(targetId);
    try {
      const result = await history({ businessId, workItemId: view.workItemId, targetId, version });
      if (token !== sequence.current) return;
      if (result.targetId !== targetId || result.workItemId !== view.workItemId || result.version !== version) throw new Error();
      setPast(result);
    } catch {
      if (token !== sequence.current) return;
      setReading('');
      setMessage('暂时无法读取这个版本，请重新查看。');
    }
  }

  async function perform(command?: WorkBasisCommand) {
    if (inFlight.current) return;
    ++sequence.current;
    setReading('');
    setPast(undefined);
    inFlight.current = true;
    setBusy(true);
    setMessage('');
    let saved = false;
    try {
      if (command) {
        await save(command);
        saved = true;
        if (command.scope === 'target' && command.fields.body) {
          setDrafts(previous => {
            const next = { ...previous };
            delete next[command.targetId];
            return next;
          });
        }
        setRetry(undefined);
      }
      const next = await reload();
      if (next.workItemId !== view.workItemId) throw new Error();
      setView(next);
      setStale(false);
      setExpanded('');
      setDetail(undefined);
      setMessage(command?.scope === 'reopen' ? '对话已重开，稿件版本不变。' : command?.scope === 'target' ? '已追加新草稿，原稿和回执不变。'
        : command ? '共用稿已切换到新定位。原稿保留，各平台需分别确认。' : '已读取最新状态。');
    } catch (e) {
      const code = e instanceof Error ? e.message : '';
      if (command && !saved && !['GROWTH_VERSION_CONFLICT', 'GROWTH_NOT_FOUND', 'GROWTH_WORK_DELETED', 'GROWTH_OFF', 'GROWTH_TARGET_PUBLISHED',
        'GROWTH_POSITIONING_REQUIRED', 'GROWTH_INPUT_INVALID', 'GROWTH_MEMBERSHIP_REQUIRED'].includes(code)) {
        setRetry(command);
        setMessage('还没确认保存结果，请用原请求重试。');
      } else {
        setRetry(undefined);
        setStale(true);
        setExpanded('');
        setDetail(undefined);
        setMessage(saved ? '保存成功，暂时无法读取新版本。请刷新状态。' : code === 'GROWTH_VERSION_CONFLICT'
          ? '另一处已更新，这次没有保存。请刷新后重新查看差异。'
          : code === 'GROWTH_WORK_DELETED' ? '作品已删除，无法保存。请刷新状态。' : '当前无法继续，请刷新并核对权限和作品状态。');
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function confirm(previewHash: string, target?: Comparison) {
    if (blocked || readOnly || detail?.previewHash !== previewHash) return;
    const text = target && !target.available && target.form !== 'video' ? drafts[target.targetId]?.text.trim() : undefined;
    const common = { businessId, workItemId: view.workItemId, manifestRevision: view.manifestRevision,
      requestId: crypto.randomUUID(), previewHash, confirmed: true as const };
    if (target && unchanged(target) && target.form !== 'video') {
      void perform({ scope: 'reopen', businessId, workItemId: view.workItemId, manifestRevision: view.manifestRevision,
        confirmed: true, requestId: common.requestId, deletedSessionId: target.sessionId });
      return;
    }
    void perform(target ? { ...common, scope: 'target', targetId: target.targetId, targetRevision: target.targetRevision,
      selectedId: target.selectedId, fields: text ? { body: text } : {} } : { ...common, scope: 'shared' });
  }
  const shared = view.sharedReview;
  const refresh = <button type="button" disabled={busy || !!retry} onClick={() => void perform()}>
    <RotateCcw size={14} aria-hidden />刷新状态</button>;
  return <section ref={panel} className={s.panel} aria-label="平台稿件" aria-busy={busy}>
    <header><h2>平台稿件</h2>{!stale && refresh}</header>
    <p className={s.intro}>每个平台单独确认。更改定位不会覆盖原稿，也不会重新发布。</p>
    {readOnly && <p>当前只能查看，无法追加新版。</p>}
    {shared && <div className={s.row}>
      <div className={s.line}><b>共用稿</b><span data-attention>品牌定稿已更新</span>
        <button disabled={blocked} aria-expanded={expanded === 'shared'} onClick={() => select('shared')}>
          {expanded === 'shared' ? '收起' : '查看差异'} <ChevronDown size={14}/></button>
      </div>
      {expanded === 'shared' && <div className={s.detail}>
        <Recovery review={shared}/>
        <Changes detail={detail} oldAvailable={shared.oldAvailable}/>
        <p>仅切换下一份共用稿的定位。原稿保留，视频脚本要按新定位重新生成。</p>
        <footer><button disabled={blocked} onClick={() => select('')}>先不改</button>
          <button className={s.primary} disabled={blocked || readOnly || !detail} onClick={() => confirm(shared.previewHash)}>确认切换共用稿定位</button></footer>
      </div>}
    </div>}
    {!view.targets.length && <p>暂无可用的平台稿件。</p>}
    {view.targets.map(row => {
      const review = row.basisReview;
      const name = PLATFORMS[row.platform].name;
      const open = expanded === row.targetId;
      const same = review && unchanged(review);
      const action = open ? '收起' : same ? '查看重开说明' : review?.proposed ? '查看差异' : '查看原因';
      const text = drafts[row.targetId]?.text ?? '';
      const showing = reading === row.targetId;
      const latest = current?.find(t => t.targetId === row.targetId)?.content;
      const needsBody = review && !same && !review.available && row.form !== 'video';
      const allowed = review?.proposed && (same || row.form === 'video' || review.available || (needsBody && text.trim()));
      return <div key={row.targetId} className={s.row}>
        <div className={s.line}>
          <b>{name}</b><span>{form[row.form]}{row.version ? ` · 第 ${row.version} 版` : ' · 尚未起稿'}</span>
          <span data-attention={!!review}>{row.reason && <LockKeyhole size={13} aria-hidden />}
            {row.reason ? lock[row.reason] : same ? '对话已删除' : review && !review.proposed ? '新定位待定稿' : status[row.state]}</span>
          {row.version && <button disabled={blocked} aria-expanded={showing} aria-label={name + (showing ? ' 收起版本' : ' 查看版本')}
            onClick={() => showing ? select('') : showVersion(row.targetId, row.version!)}>
            {showing ? '收起版本' : '查看版本'}</button>}
          {review && <button aria-expanded={open} disabled={blocked} onClick={() => select(row.targetId)}
            aria-label={name + ' ' + action}>{action} <ChevronDown size={14} aria-hidden /></button>}
        </div>
        {showing && row.version && <div className={s.detail}>
          {past ? <>
            <div className={s.line}><b>第 {past.version} 版</b>
              {past.content && <span>{past.content.status === 'final' ? '定稿' : '草稿'}{past.content.simulated && ' · 模拟生成'}</span>}
              {row.version > 1 && <>
              <button disabled={past.version <= 1} onClick={() => showVersion(row.targetId, past.version - 1)}>上一版</button>
              <button disabled={past.version >= row.version} onClick={() => showVersion(row.targetId, past.version + 1)}>下一版</button>
              </>}
            </div>
            {past.content ? <article className={s.original}><strong>{past.content.title}</strong>
              <p>{past.content.body}</p>{past.content.description && <p>简介 · {past.content.description}</p>}
              {latest && past.version < row.version && <details className={s.detail}>
                <summary>与当前第 {row.version} 版对比</summary>
                {(['title', 'description', 'body'] as const).map((field, i) => <div key={field}>
                  <b>{['标题', '简介', '正文'][i]}</b>
                  {past.content?.[field] === latest[field] ? ' · 相同' : <>
                    <p>原版　{past.content?.[field] || '空'}</p><p>当前　{latest[field] || '空'}</p>
                  </>}
                </div>)}
              </details>}
              {!past.content.versionId && past.version < row.version && <p>旧定位下的版本只能查看，不能恢复或撤销。</p>}
              {restore && !row.reason && !row.basisReview && past.content.versionId && past.version < row.version &&
                <footer><button onClick={() => restore(past, false)}>按此版另存草稿</button>
                  {past.version === row.version - 1 && <button onClick={() => restore(past, true)}>撤销上次改版</button>}</footer>}
            </article> : <p>{reopenNotice(row, past.version) || '这个版本的来源或素材已不可用，无法查看原稿。'}</p>}
          </> : <p role="status">正在读取版本…</p>}
        </div>}
        {row.state === 'position' && !review && <p>请先核对账号定位和原稿权限。</p>}
        {open && review && <div className={s.detail}>
          <ComparisonText review={review} detail={detail}/>
          {needsBody && review.proposed && <label>新稿正文<textarea rows={6} maxLength={20000} value={text} disabled={blocked || readOnly}
            onChange={e => setDrafts({ ...drafts, [row.targetId]: { name, text: e.target.value } })}/></label>}
          <footer><button disabled={blocked} onClick={() => select('')}>先不改</button>
            {review.proposed && <button className={s.primary} disabled={blocked || readOnly || !detail || !allowed}
              onClick={() => confirm(review.previewHash, review)}><Check size={15} aria-hidden />{same
                ? row.form === 'video' ? '重开并生成脚本' : '确认重开对话'
                : review.version ? '确认并另起新版' : '确认并生成第 1 版'}</button>}</footer>
        </div>}
      </div>;
    })}
    {message && <div data-result tabIndex={-1} role="status" className={s.message}>{message}
      {stale && Object.values(drafts).some(d => d.text.trim()) && '你填写的正文已保留在本页。'}
      {stale && refresh}
      {retry && <button disabled={busy} onClick={() => void perform(retry)}>重试原请求</button>}</div>}
    {Object.entries(drafts).map(([id, draft]) => {
      const row = view.targets.find(t => t.targetId === id);
      const r = row?.basisReview;
      const editable = !!r?.proposed && !unchanged(r) && !r.available && r.form !== 'video' && !readOnly;
      if (!draft.text.trim() || (expanded === id && editable)) return null;
      return <DraftCopy key={id} {...draft} editable={editable} blocked={busy || !!retry} discard={() => {
        panel.current?.querySelector<HTMLButtonElement>('header button')?.focus();
        setDrafts(previous => {
          const next = { ...previous };
          delete next[id];
          return next;
        });
      }}/>;
    })}
  </section>;
}

function DraftCopy({ name, text, editable, blocked, discard }: {
  name: string; text: string; editable: boolean; blocked: boolean; discard: () => void;
}) {
  const [message, setMessage] = useState('');
  const [checking, setChecking] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setMessage('正文已复制。');
    } catch {
      setMessage('无法自动复制，请选中上方正文手动复制。');
    }
  }
  return <details className={s.detail} onToggle={e => {
    if (!e.currentTarget.open) { setChecking(false); setMessage(''); }
  }}>
    <summary>{name} · {editable ? '有未保存的正文' : '取回未保存的正文'}</summary>
    <p>{editable && `展开 ${name} 的差异可继续编辑。`}仅保留在当前页面，离开或重新加载页面前请复制。</p>
    <textarea aria-label={name + ' 未保存的正文'} rows={6} readOnly value={text} onFocus={e => e.target.select()}/>
    {message && <p role="status">{message}</p>}
    {checking ? <footer>清除后无法取回这段未保存的正文。
      <button onClick={() => setChecking(false)}>取消</button><button disabled={blocked} onClick={discard}>确认清除</button>
    </footer> : <footer><button onClick={copy}>复制正文</button>
      <button disabled={blocked} onClick={() => { setMessage(''); setChecking(true); }}>不再保留</button></footer>}
  </details>;
}
