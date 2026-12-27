/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, ChevronLeft, CopyPlus } from 'lucide-react';
import { trpc } from '@/trpc/client';
import type { LoopPageProps } from '../loop-page';
import type { Slot } from '../delivery/plan';
import { Advice } from './topic-context';
import { copyPatch, findWork, titleIdeas, type Body, type Copy } from './model';
import s from './writing.module.css';

type Props = LoopPageProps & { slot: Slot; workItemId: string };
type Ready = Props & {
  topic: string;
  copy: Copy;
  manuscript: Body | null;
  script: boolean;
  simulatedScript: boolean;
  locked: string;
  reload: () => Promise<unknown>;
};

const fresh = { refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false, gcTime: 0 } as const;

export function WorkCanvas(props: Props) {
  const { workItemId, facts } = props;
  const copy = trpc.growth.workCopy.useQuery({ businessId: facts.businessId, workItemId }, fresh);
  const library = trpc.opc.library.useQuery({ search: '', from: null, to: null }, fresh);
  const reload = () => Promise.all([copy.refetch(), library.refetch()]);
  if (copy.isError || library.isError) return <p role="alert">
    无法读取作品。<button onClick={reload}>重新读取</button>
  </p>;
  if (!copy.isFetchedAfterMount || !library.isFetchedAfterMount || !copy.data || !library.data) {
    return <p role="status">正在读取作品…</p>;
  }
  const item = findWork(library.data, facts.businessId, workItemId);
  if (!item) return <p role="alert">作品暂不可用。<button onClick={() => props.open('works')}>返回作品</button></p>;
  const script = item.contentType === 'video';
  if (props.slot.platforms.includes('youtube') && !script) return <p role="alert">
    YouTube 需要自录视频。当前作品格式不符，不能作为视频改稿或模拟发布。
    <button onClick={() => props.open('works')}>返回作品</button>
  </p>;
  const versions = item.content.filter(v => v.kind === (script ? 'script' : 'brief'));
  const simulatedScript = script && versions.some(v => v.version === 1 && v.contentAvailable && v.body.startsWith('【模拟脚本】'));
  const manuscript = versions.sort((a, b) => b.version - a.version)[0];
  const sent = item.publication?.status === 'published' || facts.publications.some(row =>
    row.workItemId === workItemId && !['cancelled', 'failed'].includes(row.state));
  const locked = props.readOnly ? '可以查看已保存的作品和历史版本。订阅后可继续创作。'
    : sent ? '这条作品已登记发布，只能查看。'
      : !item.sourceAvailable || manuscript?.contentAvailable === false ? '来源已不可用，不能继续改稿。' : '';
  return <Editor key={locked} {...props} topic={item.title} locked={locked} manuscript={manuscript ?? null} reload={reload}
    script={script} simulatedScript={simulatedScript} copy={copy.data.copy ?? { version: 0, title: '', description: '' }} />;
}

function FirstScript({ businessId, workItemId, slotId, disabled, reload }: {
  businessId: string; workItemId: string; slotId: string; disabled: boolean; reload: Ready['reload'];
}) {
  const access = trpc.firstLoop.access.useQuery(undefined, fresh);
  const simulate = trpc.growth.simulateScript.useMutation({ retry: false });
  const request = useRef<string | null>(null);
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [issue, setIssue] = useState('');
  if (access.isError) return <p role="alert">暂时无法核对模拟权限。
    <button type="button" onClick={() => void access.refetch()}>重试</button></p>;
  if (!access.isFetchedAfterMount) return <p role="status">正在核对模拟权限…</p>;
  if (!access.data?.actor) return <p>还没有可追溯的口播首稿。当前账号暂不能模拟，可先保存标题和简介。</p>;

  async function create() {
    if (disabled || busy.current || access.isFetching) return;
    busy.current = true;
    setPending(true);
    setIssue('');
    request.current ??= crypto.randomUUID();
    try {
      await simulate.mutateAsync({ businessId, workItemId, slotId, requestId: request.current });
    } catch (error) {
      setIssue(error instanceof Error && error.message === 'GROWTH_VERSION_CONFLICT'
        ? '作品已有新版本，请核对最新内容。' : '创建结果待核对。请检查已保存的稿件后再重试。');
    } finally {
      // A lost response or a competing tab can both leave a valid first version on the server.
      await reload().catch(() => setIssue('暂时无法读取最新稿件，请刷新核对。'));
      busy.current = false;
      setPending(false);
    }
  }

  return <div className={s.note}>
    <p>用模板模拟一版口播稿，仅用于练习。不会调用真实模型，不扣积分，也不会生成成片。</p>
    <button type="button" disabled={disabled || pending || access.isFetching} onClick={create}>
      {pending ? '正在核对首稿…' : '生成模拟口播首稿'}
    </button>
    {issue && <p role="alert">{issue}</p>}
  </div>;
}

function Node({ number, label, status, children, current }: {
  number: number; label: string; status: string; children: ReactNode; current?: boolean;
}) {
  return <section className={s.row} data-current={current}>
    <i>{number}</i>
    <div className={s.node}>
      <h3>{label} <small>{status}</small></h3>
      {children}
    </div>
  </section>;
}

function History({ businessId, workItemId, version }: { businessId: string; workItemId: string; version: number }) {
  const [number, setNumber] = useState(version);
  const history = trpc.growth.workCopy.useQuery({ businessId, workItemId, version: number }, fresh);
  return <div className={s.note}>
    <button onClick={() => setNumber(number - 1)} disabled={number === 1}>上一版</button>
    <span> 第 {number} 版 </span>
    <button onClick={() => setNumber(number + 1)} disabled={number === version}>下一版</button>
    {history.isError ? <p role="alert">这一版暂不可用</p>
      : history.isFetchedAfterMount && history.data?.copy?.version === number
        ? <><h4>{history.data.copy.title || '未填标题'}</h4><p>{history.data.copy.description || '未填简介'}</p></>
        : <p>正在读取…</p>}
  </div>;
}

// A local edit never includes untouched server content. A newer version of another
// field can then appear immediately without becoming part of the next save.
type Draft = { title?: string; description?: string; text?: string; copyVersion: number; bodyVersion: number };
function restored(key: string, fallback: Draft): Draft {
  try {
    const draft: Draft = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (draft && [draft.title, draft.description, draft.text].every(v => v === undefined || typeof v === 'string')
      && Number.isInteger(draft.copyVersion) && Number.isInteger(draft.bodyVersion)
      && draft.copyVersion <= fallback.copyVersion && draft.bodyVersion <= fallback.bodyVersion) return draft;
  } catch { /* Storage may be unavailable in private browsing. */ }
  return fallback;
}

function Editor({ open, facts, slot, view, copy, topic, manuscript, locked, script, simulatedScript, workItemId, reload }: Ready) {
  const key = `writing:${facts.businessId}:${workItemId}`;
  const [lastCopy, setLastCopy] = useState<Copy | null>(null);
  const [lastBody, setLastBody] = useState<Body | null>(null);
  const savedCopy = !lastCopy || copy.version >= lastCopy.version ? copy : lastCopy;
  const savedBody = (manuscript?.version ?? 0) > (lastBody?.version ?? 0) ? manuscript : lastBody;
  const latest = { title: savedCopy.title, description: savedCopy.description, text: savedBody?.body ?? '',
    copyVersion: savedCopy.version, bodyVersion: savedBody?.version ?? 0 };
  const base = { copyVersion: latest.copyVersion, bodyVersion: latest.bodyVersion };
  const [local, setLocal] = useState<Draft>(() => locked ? base : restored(key, base));
  const draft = { title: local.title ?? latest.title, description: local.description ?? latest.description,
    text: local.text ?? latest.text };
  const [status, setStatus] = useState('');
  const [issue, setIssue] = useState('');
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState(false);
  const [storageIssue, setStorageIssue] = useState(false);
  const busy = useRef(false);
  const titleField = useRef<HTMLInputElement>(null);
  const request = useRef<{ signature: string; id: string } | null>(null);
  const saveCopy = trpc.growth.saveCopy.useMutation();
  const writeBody = trpc.opc.saveContentManual.useMutation();
  const changed = draft.title.trim() !== latest.title || draft.description.trim() !== latest.description;
  const bodyChanged = draft.text.trim() !== latest.text || savedBody?.status !== 'final' || draft.title.trim() !== savedBody?.title;
  const stale = (changed && local.copyVersion !== latest.copyVersion)
    || (draft.text !== latest.text && local.bodyVersion !== latest.bodyVersion);
  const modified = changed || draft.text !== latest.text;
  const patch = copyPatch(savedCopy, draft.title, draft.description);
  const readOnly = !!locked || saving || stale;
  const bodyUnavailable = script && !savedBody;
  const canContinue = !locked && !stale && !saving && latest.title && latest.description && latest.text && !changed && !bodyChanged;

  useEffect(() => {
    if (locked) return;
    try {
      if (modified) sessionStorage.setItem(key, JSON.stringify(local));
      else sessionStorage.removeItem(key);
    } catch { setStorageIssue(true); }
  }, [local, key, locked, modified]);

  function edit(update: Partial<Draft>) {
    const next = { ...local, ...update, ...base };
    if (next.title === latest.title) delete next.title;
    if (next.description === latest.description) delete next.description;
    if (next.text === latest.text) delete next.text;
    setLocal(next);
    setIssue('');
    setStatus('');
  }

  function requestId(signature: string) {
    if (request.current?.signature !== signature) request.current = { signature, id: crypto.randomUUID() };
    return request.current.id;
  }

  async function save(part: 'copy' | 'body') {
    if (busy.current || readOnly) return;
    busy.current = true;
    setSaving(true);
    setStatus('');
    setIssue('');
    try {
      if (part === 'copy' && patch) {
        const input = { businessId: facts.businessId, workItemId, expectedVersion: latest.copyVersion, ...patch };
        const result = await saveCopy.mutateAsync({ ...input, requestId: requestId(JSON.stringify(input)) });
        const next = { ...savedCopy, ...patch, version: result.version };
        setLastCopy(next);
        setLocal({ ...base, text: local.text, copyVersion: next.version });
        setStatus(`标题和简介已存为第 ${result.version} 版。`);
      } else if (part === 'body' && !changed && !bodyUnavailable) {
        const input = {
          workItemId, kind: script ? 'script' as const : 'brief' as const, expectedVersion: latest.bodyVersion,
          sourceContentId: savedBody?.id ?? null, status: 'final' as const, title: latest.title, body: draft.text.trim(),
        };
        const result = await writeBody.mutateAsync({ ...input, requestId: requestId(JSON.stringify(input)) }) as Body;
        setLastBody(result);
        setLocal({ ...base, bodyVersion: result.version });
        setStatus(`正文已存为第 ${result.version} 版。`);
      }
    } catch (error) {
      setIssue(error instanceof Error && error.message === 'GROWTH_MEMBERSHIP_REQUIRED'
        ? '当前账号需要有效会员才能保存。' : '还没确认保存结果。已保留当前编辑，正在核对版本。');
      await reload();
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return <section className={s.frame}>
    <header className={s.header}>
      <button onClick={() => open('works')}><ChevronLeft size={15} />返回作品</button>
      <h2>{topic}</h2><small>{slot.plannedOn}</small>
    </header>
    <div className={s.canvas}>
      <div className={s.flow}>
        {locked && <p className={s.note}>{locked}</p>}
        {!locked && stale && <div role="alert" className={s.note}>
          <b>已有新版本，你的编辑还在。请先核对。</b>
          <p>最新标题和简介 · 第 {latest.copyVersion} 版</p>
          <p>{latest.title}<br />{latest.description}</p>
          <p>最新正文 · 第 {latest.bodyVersion} 版</p><p>{latest.text}</p>
          <button onClick={() => edit(latest)}>改用已保存版本</button>
          <button onClick={() => edit({})}>保留我的编辑，继续修改</button>
        </div>}
        <Node number={1} label="选题" status="已定">
          <p>{topic}</p>
          {slot.platforms.includes('youtube') && <p>YouTube · 自录视频 · 未附成片</p>}
          <Advice facts={facts} slot={slot} view={view} open={open} />
        </Node>
        <Node number={2} label="包装" current={!savedCopy.title || changed} status={latest.copyVersion ? `第 ${latest.copyVersion} 版` : '待保存'}>
          <label>标题<input ref={titleField} aria-label="标题" readOnly={readOnly} maxLength={160} value={draft.title}
            placeholder="写一个标题，或从标题提案中选一条" onChange={e => edit({ title: e.target.value })} /></label>
          <label>简介<textarea aria-label="简介" readOnly={readOnly} maxLength={5000} rows={3} value={draft.description}
            placeholder="读者能从这条作品里带走什么？" onChange={e => edit({ description: e.target.value })} /></label>
          <div className={s.actions}>
            {!locked && <button disabled={readOnly || !patch} onClick={() => save('copy')}>保存标题和简介</button>}
            {latest.copyVersion > 0 && <button onClick={() => setHistory(!history)}>{history ? '收起历史' : '历史版本'}</button>}
          </div>
          {history && <History businessId={facts.businessId} workItemId={workItemId} version={latest.copyVersion} />}
        </Node>
        <Node number={3} label={script ? '口播稿' : '写稿'} current={!!savedCopy.title && !changed}
          status={bodyUnavailable ? '缺少首稿' : latest.bodyVersion ? `第 ${latest.bodyVersion} 版` : '待保存'}>
          {simulatedScript && <p className={s.note}>首稿来源 · 模拟脚本（模板练习，未附成片）</p>}
          {bodyUnavailable && (locked || !slot.platforms.includes('youtube'))
            ? <p className={s.note}>还没有可追溯的口播首稿，无法改稿或模拟发布。{!locked && '可先保存标题和简介。'}</p>
            : bodyUnavailable ? <FirstScript businessId={facts.businessId} workItemId={workItemId} slotId={slot.id}
              disabled={readOnly} reload={reload} /> : <>
            <label>正文<textarea aria-label="正文" rows={8} readOnly={readOnly} maxLength={20000} value={draft.text}
              placeholder="先写一句开场…" onChange={e => edit({ text: e.target.value })} /></label>
            {!locked && <div className={s.actions}>
              <button disabled={readOnly || !draft.text.trim() || !latest.title || changed || !bodyChanged}
                onClick={() => save('body')}>保存正文</button>
              {(!latest.title || changed) && <small>请先保存上面的标题和简介。</small>}
            </div>}
          </>}
        </Node>
      </div>
      {!locked && <aside className={s.dock}>
        <h3><CopyPlus size={16} />标题提案 <small>本地模板 · 10 条</small></h3>
        <ol className={s.ideas}>{titleIdeas(topic).map((title, i) =>
          <li key={title}><small>{i + 1}</small><span>{title}</span>
            <button disabled={readOnly || title === draft.title} onClick={() => {
              edit({ title });
              titleField.current?.focus();
            }}>
              {title === draft.title ? '已选' : '用这条'}</button></li>)}</ol>
      </aside>}
    </div>
    <footer className={s.footer}>
      {storageIssue && <span role="alert">浏览器未能暂存草稿，请在离开前保存。</span>}
      {issue && <span role="alert">{issue}</span>}
      <small role="status">{saving ? '保存中…' : status}</small>
      {!locked && !latest.description && !changed && latest.title && <small>模拟发布前，请补充简介。</small>}
      {locked ? <button className={s.next} onClick={() => open('review', slot.id)}>查看复盘</button>
        : <button className={s.next} disabled={!canContinue} onClick={() => open('schedule', slot.id)}>
          下一步：模拟发布 <ArrowRight size={15} /></button>}
    </footer>
  </section>;
}
