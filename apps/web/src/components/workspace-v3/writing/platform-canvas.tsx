/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { consumeTrip, readTrip, rememberTrip, tripKey, type Draft } from './library-trip';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, LockKeyhole, RefreshCw } from 'lucide-react';
import type { CanvasCommand, CanvasData, CanvasResult, PlatformHistory } from '@repo/api/src/shared/growth';
import { DraftButton, useDraftQuery } from '../schedule/calendar';
import { useWorkspaceLeaveGuard } from '../workspace-history';
import { PLATFORMS } from '../platforms';
import { CanvasCompare } from './manuscript-compare';
import { PlatformHashtags } from './platform-hashtags';
import { CanvasView } from './canvas-view';
import { Node } from './canvas-parts';
import { titleIdeas } from './model';
import { reopenNotice, WorkBasis } from './work-basis';
import { Platforms, Promote, Sync } from './platform-sync';
import { createThumbnailCache } from './thumbnail-queue';
import { MediaPicker, MediaPreview, prepareMedia } from './platform-media';
import { Derive, Media, Receipts, Submit } from './platform-tools';
import { command, keyOf, ref, editPatch, formats, labels, type Asset, type CanvasIO, type Field, type TextFields } from './platform-data';
import c from './canvas.module.css';
import s from './platform.module.css';
import w from './writing.module.css';

const tabs = ['预览', '平台与版本', '同步', '回执'] as const;
const locks = { historical: '已有发布记录，原稿只读', pending: '等待模拟结果', unknown: '结果待查',
  cancelling: '取消待确认', published: '模拟成功，原稿已锁定' };
type Props = {
  calendarReady: boolean;
  actor?: string;
  focus?: { panel: 'draft' | 'receipt'; platform: string; publicationId?: string };
  day: string; io: CanvasIO; initial: CanvasData; readOnly: boolean; back: () => void; open: (id: string) => void;
};
type Task = {
  attempt?: { publicationId: string; revision: number };
  send: () => Promise<CanvasResult | void>; message: string; clear?: string; mediaOnly?: boolean; command?: CanvasCommand; hashtags?: boolean };

export function PlatformCanvas(props: Props) {
  const Canvas = props.calendarReady ? CalendarEditor : Editor;
  return <Canvas key={(props.actor ?? '') + ':' + props.initial.businessId + ':' + props.initial.workItemId} {...props}/>;
}

function CalendarEditor(props: Props) {
  const schedule = useDraftQuery({ ...keyOf(props.initial), day: props.day });
  return <Editor {...props} schedule={schedule}/>;
}

function Editor({ actor, day, initial, focus, io, readOnly, back, open, schedule, calendarReady }:
  Props & { schedule?: ReturnType<typeof useDraftQuery> }) {
  const [data, setData] = useState(initial);
  const key = tripKey(actor, initial);
  const [trip] = useState(() => readTrip(key, initial));
  const [picked, pick] = useState<string | undefined>(trip?.id);
  const scope = picked ?? (initial.view.targets.find(t => t.platform === focus?.platform)
    ?? initial.view.targets.find(t => t.platform === initial.primary))?.targetId;
  const [tab, setTab] = useState<typeof tabs[number]>(focus?.panel === 'receipt' ? '回执' : '预览');
  const [drafts, setDrafts] = useState<Record<string, Draft>>(trip?.drafts ?? {});
  const [tagEdits, setTagEdits] = useState<Record<string, { versionId: string; sourceId: string }>>({});
  const [notice, notify] = useState('');
  const [retry, setRetry] = useState<Task>();
  const [stale, setStale] = useState(false);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [basisBusy, setBasisBusy] = useState(false);
  const [basisDirty, markBasis] = useState(false);
  const [active, activate] = useState(trip?.active ?? 3);
  const [all, expand] = useState(trip?.all ?? true);
  const [collapsed, collapse] = useState<number[]>(trip?.collapsed ?? []);
  const canvas = useRef<HTMLElement>(null);
  const field = useRef(trip?.field);
  useEffect(() => {
    consumeTrip(key);
    if (!trip) return;
    const node = canvas.current?.querySelector('[data-active=true]');
    const focus = trip.field && node?.querySelector<HTMLElement>('[aria-label="' + trip.field + '"]');
    (focus || node?.querySelector('button'))?.focus();
  }, [trip, key]);
  const [idea, nextIdea] = useState(1);
  const [generation, bump] = useState(0);
  const sending = useRef(false);
  const current = useRef(true);
  const tools = useRef<HTMLElement>(null);
  const openReview = useRef<(id: string) => void>(null);
  const resultNotice = useRef<HTMLDivElement>(null);
  const [child, setChild] = useState<string>();
  const index = data.view.targets.findIndex(t => t.targetId === scope);
  const t = data.view.targets[index];
  const d = data.details[index];
  // A new target or a freshly loaded canvas must not inherit previously authorized images.
  const thumbnails = useMemo(() => t && createThumbnailCache(), [t]);
  const id = t?.targetId ?? 'shared';
  const name = t ? PLATFORMS[t.platform].name : '共用稿';
  const shared = data.shared;
  const value = t ? d.content : shared;
  const basis = d ? d.targetRevision + ':' + d.selectedId : shared?.previewHash ?? '';
  const draft = drafts[id];
  const obsolete = !!draft && draft.basis !== basis;
  const text = (field: Field) => draft?.changes[field] ?? value?.[field] ?? '';
  const assets: Asset[] = draft?.assets ?? d?.content?.assets ?? [];
  const video = (t?.form ?? data.form) === 'video';
  const blocked = busy || stale || !!retry || basisBusy;
  const reopen = reopenNotice(t);
  const frozen = !!t?.reason || !!t?.basisReview || t?.state === 'position';
  const unavailable = !!d && !!d.selectedId && !d.content;
  const hiddenDraft = unavailable
    ? d.canReplaceMedia ? '素材暂不可用，原稿还在。' : video ? '原脚本来源暂不可用。' : '原稿来源暂不可用。'
    : !t && !shared ? data.reopenShared ? '请先重开共用稿对话。' : '请先核对品牌定位和来源。' : '';
  const needsScript = video && (t ? !value && !d.canReplaceMedia : shared?.needsRoot);
  const disabled = blocked || readOnly || obsolete || frozen || (!t && !shared) || !!needsScript || !!d?.canReplaceMedia;
  const changed = editPatch(draft?.changes ?? {}, value);
  const dirty = Object.keys(drafts).length > 0 || basisDirty;
  // A failed daily read can remove a task-only work and unmount this editor.
  // Wait for all drafts, including other platforms, then recheck the current permission.
  const pendingDayRefresh = useRef(false);
  useEffect(() => {
    if (!pendingDayRefresh.current || dirty || busy || basisBusy) return;
    pendingDayRefresh.current = false;
    io.refreshDay?.();
  });
  const mode = { active, all, collapsed, select: (n: number) => {
    collapse(all ? collapsed.includes(n) ? collapsed.filter(i => i !== n) : [...collapsed, n]
      : active === n && !collapsed.includes(n) ? [n] : []);
    activate(n);
  }};
  useEffect(() => {
    current.current = true;
    return () => { current.current = false; };
  }, []);
  const leave = useWorkspaceLeaveGuard(dirty, busy || basisBusy || !!retry, basisDirty ? undefined :
    () => rememberTrip(key, { id, active, all, collapsed, drafts, field: field.current }));

  useEffect(() => {
    if (notice && !busy) resultNotice.current?.focus();
  }, [notice, busy]);

  function showTool(next: typeof tab, reviewId?: string) {
    setTab(next);
    if (reviewId) openReview.current?.(reviewId);
    requestAnimationFrame(() => {
      const selected = tools.current?.querySelector<HTMLButtonElement>('[aria-pressed=true]');
      selected?.focus({ preventScroll: true });
      tools.current?.scrollIntoView({ block: 'start', inline: 'nearest' });
    });
  }

  function discard(key: string, mediaOnly = false) {
    setDrafts(prev => {
      const next = { ...prev };
      const item = prev[key];
      if (mediaOnly && item && Object.keys(item.changes).length) {
        next[key] = { ...item, assets: undefined, basis: 'recover-only' };
      } else delete next[key];
      return next;
    });
  }
  function update(patch: Partial<TextFields>, media?: Asset[]) {
    const changes = { ...draft?.changes, ...patch };
    const next = media ?? draft?.assets;
    const modified = next && JSON.stringify(next) !== JSON.stringify(d?.content?.assets ?? []);
    // Preserve trailing spaces and line breaks between keystrokes. Only the save payload is trimmed.
    if (!modified && !Object.entries(changes).some(([field, input]) => input !== (value?.[field as Field] ?? ''))) return discard(id);
    setDrafts(prev => ({ ...prev, [id]: { basis, name, changes, assets: modified ? next : undefined } }));
  }
  async function refresh() {
    const next = await io.load(keyOf(data));
    if (next.workItemId !== data.workItemId || next.businessId !== data.businessId) throw Error('GROWTH_NOT_FOUND');
    if (current.current) {
      setData(next);
      setStale(false);
      bump(n => n + 1);
    }
    return next.view;
  }
  async function checkPending() {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      const attempt = retry?.attempt;
      const latest = attempt && await io.receipt({ ...keyOf(data), publicationId: attempt.publicationId });
      await refresh();
      if (latest && attempt && latest.revision !== attempt.revision) {
        setRetry(undefined);
        notify('已查回更新的模拟回执，请核对最新结果。');
        return;
      }
      setChecked(true);
      notify('已查回最新状态，请核对原请求。');
    } catch {
      notify('查回失败，请稍后重试。');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  async function perform(task?: Task) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    notify('');
    let saved = false;
    try {
      if (!task) void schedule?.refetch();
      const result = await task?.send();
      if (!current.current) return;
      saved = !!task;
      if (task?.clear) discard(task.clear, task.mediaOnly);
      setRetry(undefined);
      const cmd = task?.command;
      if (task?.hashtags && cmd?.op === 'save' && cmd.selectedId && result && 'versionId' in result) {
        const edit = { versionId: result.versionId, sourceId: cmd.selectedId };
        setTagEdits(prev => ({ ...prev, [cmd.targetId]: edit }));
      }
      if (cmd?.op === 'derive' && result && 'workItemId' in result) {
        setChild(result.workItemId);
      }
      if (result && 'publicationId' in result) setTab('回执');
      if (result && 'targetId' in result && task?.command?.op === 'target') {
        pick(task.command.active ? result.targetId : 'shared');
        setTab('预览');
      }
      await refresh();
      notify(task?.message ?? '已读取最新版本。');
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      const unknown = !/^GROWTH_(?!UNAVAILABLE)[A-Z_]+$/.test(code);
      if (task && !saved && unknown) {
        setChecked(false);
        setRetry(task);
        notify('没有收到确定结果。请先查回，再沿用原请求核对。');
      } else {
        setRetry(undefined);
        setStale(true);
        const submitConflict = code === 'GROWTH_VERSION_CONFLICT' && task?.command?.op === 'confirm' && schedule;
        if (submitConflict) void schedule.refetch();
        notify(saved ? '保存成功，暂时无法读取新版本。请刷新。' : submitConflict
          ? '本次未提交，稿件或日历草案可能已更新。请刷新画布后核对。'
          : code === 'GROWTH_VERSION_CONFLICT' && task?.command?.op==='save' && task.command.assets?.length
          ? '稿件或素材授权已变化。请刷新，移除失效素材后重新选择。手写内容保留在本页。'
          : code === 'GROWTH_VERSION_CONFLICT'
          ? '另一处已更新，本次没有保存。刷新后请重新核对，手写内容保留在本页。'
          : code === 'GROWTH_MEDIA_REQUIRED' ? '素材已变化，请刷新，移除失效素材后重新选择。' : '无法继续，请刷新并核对权限、来源和版本。');
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  function execute(input: CanvasCommand, message: string, hashtags = false) {
    if (blocked || readOnly) return;
    const clear = ['save', 'shared'].includes(input.op) && draft ? id : undefined;
    const media = input.op === 'save' && prepareMedia(input);
    if (input.op === 'save' && media === false) return;
    const cmd = media ? media.command : input;
    let attempted = false;
    const send = async () => {
      if (!media || !media.claims.length || !io.media) {
        const result = await io.change(cmd);
        if (cmd.op === 'save' && cmd.action !== 'edit') pendingDayRefresh.current = true;
        return result;
      }
      const retry = attempted;
      attempted = true;
      return io.media.save(media, retry);
    };
    const mediaOnly = input.op === 'save' && !!d?.canReplaceMedia && !Object.keys(input.fields).length;
    if (mediaOnly && draft && Object.keys(draft.changes).length) message += '未保存的文字请在下方取回。';
    void perform({ command: cmd, send, message, clear, hashtags, mediaOnly });
  }
  function save() {
    if (!t && shared) execute({ ...command(data), op: 'shared', fields: changed, previewHash: shared.previewHash },
      '共用稿已保存。各平台原稿不变，去同步页核对差异。');
    if (d) execute({ ...command(data), op: 'save', ...ref(d), action: d.final ? 'fork' : 'edit', fields: changed,
      ...draft?.assets && { assets } }, name + ' 已另存新版，其他平台不变。');
  }
  function restore(past: PlatformHistory, undo: boolean) {
    const row = data.details.find(v => v.targetId === past.targetId);
    if (row && past.content?.versionId && !dirty) execute({ ...command(data), op: 'save', ...ref(row),
      action: undo ? 'undo' : 'restore', sourceId: past.content.versionId, fields: {} }, '已按历史稿追加新版，未改动旧稿。');
  }
  const canSave = draft && (!!draft.assets || Object.keys(changed).length > 0) && !disabled && (text('title').trim() || !Object.hasOwn(changed, 'title')) &&
    (text('body').trim() || (!t && !Object.hasOwn(changed, 'body')));
  const picker = io.media && t && thumbnails && <MediaPicker
    key={[id, basis, video ? null : generation].join(':')} data={data} target={t} io={io.media}
    thumbnails={thumbnails} assets={assets} update={next => update({}, next)} />;
  const badge = value?.simulated ? ' · 模拟生成' : '';
  const suggestions = titleIdeas(data.title);
  // Rows belong to this work, including drafts scheduled outside the visible day.
  const checking = !!t?.confirmation && schedule?.isPending;
  const hasDraft = !!t?.confirmation && !schedule?.isError && schedule?.data?.rows.some(row => row.targetId === t.targetId && row.active);
  const state = t?.reason ? locks[t.reason] : reopen ? '对话已删除' : frozen ? '待核对定位'
    : unavailable ? '暂不可用' : d?.content?.outdated.length ? '共用稿已更新'
    : checking ? '核对日历草案中' : hasDraft ? '有日历草案'
    : t?.confirmation ? '可模拟提交' : d?.final ? '定稿' : value ? '草稿' : '待准备';
  return <section ref={canvas} className={w.frame + ' ' + c.editor + ' ' + s.shell} aria-label="平台制作画布"
    onFocus={event => {
      const label = event.target.getAttribute('aria-label');
      if (label === '标题' || label === '简介' || label === '脚本' || label === '正文') {
        field.current = label;
        activate(label === '标题' || label === '简介' ? 2 : 3);
      }
    }}>
    <header className={c.top}>
      <button aria-label="返回作品" className={c.back} disabled={busy || basisBusy || !!retry} onClick={() => leave(back)}><ChevronLeft size={18}/></button>
      <h2 title={data.title}>{data.title}</h2>
      <small>主账号 · {PLATFORMS[data.primary].name}</small>
      <div className={c.switches}>
        <button aria-pressed={!all} onClick={() => { expand(false); collapse([]); }}>只展开当前</button>
        <button aria-pressed={all} onClick={() => { expand(true); collapse([]); }}>全部展开</button>
      </div>
      <button disabled={busy || basisBusy} onClick={() => retry ? checkPending() : perform()}><RefreshCw size={14}/>刷新画布</button>
    </header>
    <nav className={s.strip} aria-label="稿件范围">
      {[{ targetId: 'shared', name: '共用稿' }, ...data.view.targets.map(row => ({
        ...row, name: PLATFORMS[row.platform].name,
      }))].map(row => <button key={row.targetId} aria-pressed={id === row.targetId} disabled={busy}
        onClick={() => { pick(row.targetId); activate(3); collapse([]); }}>
        {'reason' in row && !!row.reason && <LockKeyhole size={13}/>}
        {row.name}{'version' in row && row.version ? ' · v' + row.version : ''}{drafts[row.targetId] && ' · 未存'}
      </button>)}
      <button onClick={() => showTool('平台与版本')}>调整平台</button>
      <small>{readOnly ? '仅可查看' : '模拟 · 不会真实发布'}</small>
    </nav>
    {notice && <div ref={resultNotice} tabIndex={-1} className={s.notice} role="status">{notice}
      {retry && <button disabled={busy || basisBusy || !checked} onClick={() => perform(retry)}>核对原请求</button>}
      {child && <button onClick={() => leave(() => open(child))}>进入新作品</button>}
    </div>}
    {Object.entries(drafts).map(([key, item]) => {
      const row = data.details.find(r => r.targetId === key);
      const stored = row ? row.targetRevision + ':' + row.selectedId : key === 'shared' ? shared?.previewHash : null;
      if (stored === item.basis) return null;
      return <details className={s.notice} key={key}>
        <summary>{item.name} 版本已变，取回未保存的修改</summary>
        {Object.entries(item.changes).map(([f, v]) => <label key={f}>{labels[f as Field]}<textarea readOnly value={v}/></label>)}
        <p>请先复制要保留的文字，再按新版本编辑。素材需要重新选择。</p>
        <button disabled={busy || !!retry} onClick={() => window.confirm('确认已取回所需文字，并清除旧修改？') && discard(key)}>清除旧修改</button>
      </details>;
    })}
    <div className={c.canvas}>
      <CanvasView>
        <div className={s.heading}><b>{name} · {formats[t?.form ?? data.form]}</b><span>{state}{badge}</span></div>
        {frozen && <p className={w.note}>{t.reason && <span>{locks[t.reason]}，原稿已锁定，不能修改。</span>}
          {reopen || (!t.reason && '请在平台与版本里核对定位。')}
          <button disabled={!!reopen && blocked} onClick={() => showTool(t.reason && !t.basisReview ? '回执' : '平台与版本',
            reopen ? t.targetId : undefined)}>{reopen ? '查看重开说明' : '查看详情'}</button></p>}
        {!t && !shared && <div className={w.note}>{data.reopenShared ? <>
          <p>共用稿对话已删除，定位未变。重开不会恢复旧消息。</p>
          <button disabled={blocked || readOnly} onClick={() => {
            const input = { ...command(data), deletedSessionId: data.reopenShared!, scope: 'reopen' as const, confirmed: true as const };
            void perform({ send: async () => { await io.save(input); }, message: '共用稿对话已重开。' });
          }}>确认重开共用稿对话</button>
        </> : <button onClick={() => showTool('平台与版本')}>核对品牌定位和来源</button>}</div>}
        {unavailable && !reopen && <div className={w.note}>
          <strong>{hiddenDraft}</strong>
          {d.canReplaceMedia ? <>
            <p>如果只是误改了用途，请到「<a href="/app/library?tab=documents"
              style={{ textDecoration: 'underline', textUnderlineOffset: 3 }}
              target="_blank" rel="noopener noreferrer">资料库 → 我的文档</a>」改回「自写」，再刷新画布可恢复原稿。</p>
            <p>如果已撤回授权或断开账号，仅改用途无法恢复。{!frozen && !readOnly && '也可以更换或移除素材后另存。'}</p>
            {!frozen && !readOnly && <button disabled={blocked} onClick={() => execute({ ...command(data),
              op: 'save', action: d.final ? 'fork' : 'edit', ...ref(d), assets: draft?.assets ?? [], fields: {} },
            '已另存稿件并更新素材。')}>{draft?.assets?.length ? '确认更换素材' : '移除失效素材并另存'}</button>}
          </> : !frozen && !readOnly && (video ? '请重新模拟生成。' : '请重新填写正文。')}
        </div>}
        {!!d?.content?.outdated.length && !frozen && <p className={w.note}>
          共用稿已换版，请核对{d.content.outdated.map(f => labels[f]).join('、')}。{d.final ? '请先另起新版。' : '请在同步中选择采用或保留。'}</p>}
        <Node mode={mode} number={1} summary={data.originalTitle} status="已确定" done>
          {data.source && <p className={w.note}>来源《{data.source.title}》 · {
            { copy: '复制选题', angle: '换角度', split: '拆成新选题' }[data.source.action]}</p>}
          <p>{data.originalTitle}</p>{data.direction && <small>{data.direction}</small>}
        </Node>
        <Node mode={mode} number={2} summary={text('title') || '标题和简介'}
          status={reopen ? '等待重开' : unavailable ? '暂不可用' : text('title') ? '已填写' : '待填写'}>
          <label>标题<input aria-label="标题" disabled={disabled} maxLength={160} value={text('title')}
            placeholder={reopen ? '重开对话后查看' : data.title}
            onChange={e => update({ title: e.target.value })}/></label>
          {!disabled && <details className={s.block}><summary>看看其他标题</summary>
            <p>{suggestions[idea]}</p>
            <div className={s.buttons}>
              <small>模板</small>
              <button onClick={() => nextIdea((idea + 1) % suggestions.length)}>换一个建议</button>
              <button disabled={text('title') === suggestions[idea]} onClick={() => update({ title: suggestions[idea] })}>带入标题</button>
            </div>
          </details>}
          <label>简介<textarea aria-label="简介" disabled={disabled} rows={2} maxLength={5000} value={text('description')}
            onChange={e => update({ description: e.target.value })}/></label>
          {t && !disabled && !basisDirty && d.content && t.version && t.state !== 'unavailable' && t.state !== 'locked' &&
            <PlatformHashtags key={id + basis} platform={t.platform} text={d.content} version={t.version} dirty={!!draft} final={d.final}
              apply={description => execute({ ...command(data), op: 'save', ...ref(d), action: 'edit', fields: { description } },
                name + ' 简介已添加标签，原版保留。', true)}
              undo={tagEdits[id]?.versionId === d.selectedId ? () => execute({ ...command(data), op: 'save', ...ref(d),
                action: 'undo', sourceId: tagEdits[id].sourceId, fields: {} }, name + ' 已追加恢复版，原标签改动仍可在历史中查看。') : undefined}/>}
        </Node>
        <Node mode={mode} number={3} summary={video ? '脚本' : '正文'} status={state}>
          {needsScript && !frozen ? <button disabled={blocked || readOnly || (!d && !shared)} onClick={() => {
            if (d) execute({ ...command(data), ...ref(d), op: 'save', action: 'simulate', fields: {} }, '已模拟生成平台脚本。');
            else if (shared) execute({ ...command(data), op: 'promote', targetId: null, fields: ['generate'],
              previewHash: shared.previewHash }, '已模拟生成共用脚本。');
          }}>按{t ? '平台' : '品牌'}定位模拟生成脚本</button> :
            <label>{video ? '脚本' : '正文'}<textarea aria-label={video ? '脚本' : '正文'} rows={7} disabled={disabled} value={text('body')} maxLength={20000}
              onChange={e => update({ body: e.target.value })}
              placeholder={reopen ? '请先重开对话' : hiddenDraft || '写下这版要说的话…'}/></label>}
          {!readOnly && !needsScript && !frozen && !unavailable && <CanvasCompare data={data} index={index} name={name}
            modified={dirty} disabled={blocked} saving={setBusy} reconcile={async message => {
              try {
                await refresh();
                notify(message);
              } catch {
                setStale(true);
                notify('暂时无法读取最新稿件，请刷新后核对结果。');
              }
            }}/>}
          {t?.form === 'image_text' && <fieldset disabled={blocked || readOnly || frozen || obsolete}>
            <Media picker={picker} detail={d} target={t} assets={assets} update={next => update({}, next)}/></fieldset>}
        </Node>
        {video && <Node mode={mode} number={4} summary="使用已有成片" status="可跳过"/>}
        {video && t && <Node mode={mode} number={5} summary="成片" status={assets.length ? '已选成片' : d.canReplaceMedia ? '暂不可用' : '待补成片'}>
          <fieldset disabled={blocked || readOnly || frozen || obsolete || !!needsScript}>
            <Media picker={picker} detail={d} target={t} assets={assets} update={next => update({}, next)}/></fieldset>
        </Node>}
        {t && <Node mode={mode} number={6} summary="模拟提交" status={state}>
          <p>{t.reason ? locks[t.reason] : checking ? '正在核对日历草案…'
            : hasDraft ? '这个平台有日历草案，请在草案里确认模拟，或放弃草案后再提交。'
            : t.confirmation ? '在页脚核对本平台定稿后，可单独模拟提交。' :
            t.form !== 'article' && !assets.length ? '请补齐素材后再确认。' : '先保存并定稿，模拟确认只针对这一个版本。'}</p>
        </Node>}
        {t && <Node mode={mode} number={7} summary="查看模拟结果" status="不计入实绩">
          <button onClick={() => showTool('回执')}>查看模拟回执</button>
        </Node>}
      </CanvasView>
      <aside className={c.dock}>
        <nav ref={tools} className={c.tabs} aria-label="作品工具">{tabs.map(k =>
          <button key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>{k}</button>)}</nav>
        <div className={c.content}>
          {tab === '预览' && <div className={s.list}>
            <h3>{name}预览<small>{draft ? '含未保存修改' : '已存内容'}{badge}</small></h3>
            {reopen ? <p className={w.note}>{reopen}</p> : <article className={s.text}>
              <b>{text('title') || data.title}</b><p>{text('description')}</p>
              <p>{text('body') || hiddenDraft || '还没有稿件'}</p>
              {assets.map(v => {
                const label = v.label || d.media.find(m => m.asset.id === v.id)?.name || '素材';
                return <div key={[id, v.id, v.version, v.accessRevision, v.grant?.revision, video ? null : generation].join(':')}>
                  {io.media && thumbnails && !obsolete &&
                    <MediaPreview io={io.media} thumbnails={thumbnails} asset={v} video={video} name={label} />}
                  <p>{v.order}. {label}</p>
                </div>;
              })}</article>}
            {!t && shared && <p>正文 · {shared.bodyVersion ?? 0} 版　包装 · {shared.copyVersion ?? 0} 版</p>}
            {!!d?.content?.manual.length && <p>保留手改 · {d.content.manual.map(f => labels[f]).join('、')}</p>}
            {d?.content && !draft && !readOnly && !blocked && <div key={generation + id} className={s.list}>
              <Promote {...{ data, index, execute }}/><Derive {...{ data, index, execute, io }}/>
            </div>}
          </div>}
          <div hidden={tab !== '平台与版本'}>
            <WorkBasis businessId={data.businessId} initial={data.view} readOnly={readOnly || busy || !!retry || stale || !!draft}
              history={io.history} compare={io.compare} save={io.save} reload={refresh} onDirty={markBasis} onBusy={setBasisBusy}
              current={data.details} openReview={openReview}
              restore={!dirty && !blocked && !readOnly ? restore : undefined}/>
            {!readOnly && !blocked && !draft && <Platforms key={generation + id} {...{ data, index, execute }}/>}
          </div>
          {tab === '同步' && (readOnly || blocked || dirty ? <p>只读或有未保存的修改。请保存或放弃后再同步。</p> :
            <Sync key={generation} {...{ data, execute }}/>)}
          {tab === '回执' && <Receipts key={[id, t?.platform, t?.accountId, d?.selectedId, focus?.publicationId].join(':')}
            generation={generation} refreshing={busy || basisBusy} stale={stale}
            focus={focus?.panel === 'receipt' && (picked === undefined || focus.platform === t?.platform) ? focus : undefined}
            readOnly={readOnly || blocked} data={data} io={io} decide={(r, event) => {
            if (blocked) return;
            const input = { ...keyOf(data), requestId: crypto.randomUUID(), publicationId: r.publicationId, revision: r.revision };
            void perform({
              attempt: input,
              send: async () => { await (event ? io.resolve({ ...input, event }) : io.cancel(input)); },
              message: event ? '已更新模拟结果，未真实发布。' : '已申请取消。结果确认前仍锁定。',
            });
          }}/>}
        </div>
      </aside>
    </div>
    <footer className={c.footer}>
      <DraftButton ready={calendarReady} day={day} businessId={data.businessId} workItemId={data.workItemId}
        readOnly={readOnly} label="日历草案" />
      <small>{draft ? name + ' 有未保存修改' : state}</small>
      {dirty && !draft && <small>其他位置有未保存的修改，离开前请保存。</small>}
      {draft && <button disabled={blocked} onClick={() => window.confirm('确定放弃本页对' + name + '的修改？') && discard(id)}>放弃修改</button>}
      {!readOnly && !blocked && d?.content && !draft && !t.basisReview && (!frozen || d.canFork) &&
        <button onClick={() => execute({ ...command(data), op: 'save', ...ref(d), action: 'fork', fields: {} },
          '已另起草稿，原稿与确认不变。')}>{d.final || frozen ? '另起新版' : '另存一版'}</button>}
      {t && !checking && !hasDraft && !blocked && !readOnly && !draft && <Submit {...{ data, target: t, detail: d, execute }}/>}
      {!readOnly && !frozen && !disabled && !draft && d?.content && !d.final && !d.content.outdated.length &&
        <button className={w.next} onClick={() => execute({ ...command(data), ...ref(d), op: 'save', action: 'final', fields: {} },
          '已定稿，尚未提交。')}>确认定稿</button>}
      {!readOnly && !frozen && !needsScript && !d?.canReplaceMedia && (draft || !t || !d?.content) &&
        <button className={w.next} disabled={!canSave} onClick={save}>{t ? d.final ? '另存新草稿' : '保存平台稿' : '保存共用稿'}</button>}
    </footer>
  </section>;
}
