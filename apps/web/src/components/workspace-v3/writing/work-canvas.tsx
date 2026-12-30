/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { displayDate } from '../display-date';
import { DayContext } from '../goal-canvas/today';
import { useContext, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { ArrowRight } from 'lucide-react';
import { trpc } from '@/trpc/client';
import type { LoopPageProps } from '../loop-page';
import type { Slot } from '../delivery/plan';
import { ManuscriptCompare } from './manuscript-compare';
import { DraftButton } from '../schedule/calendar';
import { CanvasView } from './canvas-view';
import { VersionHistory } from './version-history';
import { CanvasHeader, Node, WorkDock } from './canvas-parts';
import { PLATFORMS } from '../platforms';
import c from './canvas.module.css';
import { Advice } from './topic-context';
import { copyPatch, findWork, type Body, type Copy, type Work } from './model';
import s from './writing.module.css';

type Props = LoopPageProps & { slot: Slot; workItemId: string };
type Ready = Props & {
  topic: string;
  copy: Copy;
  versions: Work['content'];
  manuscript: Body | null;
  script: boolean;
  simulatedScript: boolean;
  locked: string;
  restoreCalendar: RefObject<boolean>;
  reload: () => Promise<unknown>;
};

const fresh = { refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false, gcTime: 0 } as const;

export function WorkCanvas(props: Props) {
  const { workItemId, facts } = props;
  const restoreCalendar = useRef(false);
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
  const records = facts.publications.filter(row => row.workItemId === workItemId);
  const published = item.publication?.status === 'published' || records.some(row => !row.simulated && row.state === 'published');
  const scheduled = records.some(row => row.simulated && row.state === 'pending' && row.simulationScheduled);
  const sent = published || records.some(row => !['cancelled', 'failed'].includes(row.state));
  const locked = props.readOnly ? '可以查看已保存的作品和历史版本。订阅后可继续创作。'
    : published && scheduled ? '这条作品已登记发布，另有模拟排期，只能查看。'
    : scheduled ? '模拟已排，已确认的版本只能查看。'
    : sent ? '这条作品已登记发布，只能查看。'
      : !item.sourceAvailable || manuscript?.contentAvailable === false ? '来源已不可用，不能继续改稿。' : '';
  return <Editor key={locked} restoreCalendar={restoreCalendar} versions={versions} {...props} topic={item.title} locked={locked}
    manuscript={manuscript ?? null} reload={reload}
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

function Editor({ open, facts, slot, readOnly: historyOnly, view, copy, topic, versions, manuscript, locked, script,
  simulatedScript, workItemId, reload, restoreCalendar }: Ready) {
  // The lock remounts the editor. Transfer focus only if the trigger still owned it.
  const calendar = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = calendar.current;
    if (restoreCalendar.current) button?.focus();
    return () => { restoreCalendar.current = document.activeElement === button; };
  }, [restoreCalendar]);
  const key = `writing:${facts.businessId}:${workItemId}`;
  const [lastCopy, setLastCopy] = useState<Copy | null>(null);
  const [savedHere, setSavedHere] = useState<Work['content']>([]);
  const lastBody = savedHere.at(-1) ?? null;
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
  const [all, showAll] = useState(false);
  const [collapsed, collapse] = useState<number[]>([]);
  const [picked, pick] = useState<number | null>(null);
  const [storageIssue, setStorageIssue] = useState(false);
  const busy = useRef(false);
  const titleField = useRef<HTMLInputElement>(null);
  const request = useRef<{ signature: string; id: string } | null>(null);
  const saveCopy = trpc.growth.saveCopy.useMutation();
  const writeBody = trpc.opc.saveContentManual.useMutation();
  const tasks = useContext(DayContext);
  const changed = draft.title.trim() !== latest.title || draft.description.trim() !== latest.description;
  const bodyChanged = draft.text.trim() !== latest.text || savedBody?.status !== 'final' || draft.title.trim() !== savedBody?.title;
  const stale = (changed && local.copyVersion !== latest.copyVersion)
    || (draft.text !== latest.text && local.bodyVersion !== latest.bodyVersion);
  const modified = changed || draft.text !== latest.text;
  const patch = copyPatch(savedCopy, draft.title, draft.description);
  const readOnly = !!locked || saving || stale;
  const bodyUnavailable = script && !savedBody;
  const canContinue = !locked && !stale && !saving && latest.title && latest.description && latest.text && !changed && !bodyChanged;

  const nextHint = stale ? '请先核对最新版本' : bodyUnavailable ? '还缺口播首稿'
    : !draft.title.trim() ? '请先填写标题' : changed ? '请先保存标题和简介'
    : !draft.text.trim() ? '请先写正文' : bodyChanged ? '请先保存正文' : '请补充简介';

  const platform = view.platform === 'all' ? slot.platforms[0] : view.platform;
  const publication = facts.publications.find(p => p.workItemId === workItemId && p.platform === platform && p.state === 'published');
  const reviewed = publication && facts.tries.some(t => !t.sourceDeleted && t.publicationId === publication.id && t.state !== 'withdrawn');
  const packaged = !!latest.title && !!latest.description && !changed;
  const written = !!latest.text && !bodyChanged;
  const count = 1 + Number(packaged) + Number(written) + Number(!!publication) + Number(!!reviewed);
  const progress = `完成 ${count * 20}%　共 5 个开放步骤`;
  const current = publication ? 7 : !latest.title || changed ? 2 : !written ? 3 : packaged ? 6 : 2;
  const active = picked ?? current;
  const mode = { active, all, collapsed, select: (n: number) => {
    if (all) collapse(collapsed.includes(n) ? collapsed.filter(id => id !== n) : [...collapsed, n]);
    else collapse(n === active && !collapsed.includes(n) ? [n] : []);
    pick(n);
  } };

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

  function savedManuscript(result: Body) {
    void tasks?.update();
    setSavedHere(rows => [...rows, { ...result, kind: script ? 'script' : 'brief', contentAvailable: true }]);
    collapse([]);
    pick(null);
    setLocal({ ...base, bodyVersion: result.version });
    setIssue('');
    setStatus(`正文已存为第 ${result.version} 版。`);
  }

  async function reconcile(message: string) {
    setStatus('');
    setIssue(message);
    try {
      await reload();
    } catch {
      setIssue('暂时无法确认保存结果，请刷新后核对稿件和历史版本。');
    }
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
        collapse([]);
        pick(next.title ? 3 : 2);
        setLocal({ ...base, text: local.text, copyVersion: next.version });
        setStatus(`标题和简介已存为第 ${result.version} 版。`);
      } else if (part === 'body' && !changed && !bodyUnavailable) {
        const input = {
          workItemId, kind: script ? 'script' as const : 'brief' as const, expectedVersion: latest.bodyVersion,
          sourceContentId: savedBody?.id ?? null, status: 'final' as const, title: latest.title, body: draft.text.trim(),
        };
        const result = await writeBody.mutateAsync({ ...input, requestId: requestId(JSON.stringify(input)) }) as Body;
        savedManuscript(result);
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

  return <section className={`${s.frame} ${c.editor}`}>
    <CanvasHeader topic={topic} slot={slot} all={all} showAll={value => { showAll(value); collapse([]); }}
      back={() => open('works')} progress={progress}
      details={<>
        <p>{script ? '自录视频 · 未附成片' : '图文'}{simulatedScript && ' · 模拟脚本'}{modified && ' · 含未保存修改'}</p>
        <strong>{draft.title || '还没有标题'}</strong><p>{draft.description || '还没有简介'}</p><p>{draft.text || '还没有稿子'}</p>
      </>} />
    <div className={c.canvas}>
      <CanvasView>
        {locked && <p className={s.note}>{locked}</p>}
        {!locked && stale && <div role="alert" className={s.note}>
          <b>已有新版本，你的编辑还在。请先核对。</b>
          <p>最新标题和简介 · 第 {latest.copyVersion} 版</p>
          <p>{latest.title}<br />{latest.description}</p>
          <p>最新正文 · 第 {latest.bodyVersion} 版</p><p>{latest.text}</p>
          <button onClick={() => edit(latest)}>改用已保存版本</button>
          <button onClick={() => edit({})}>保留我的编辑，继续修改</button>
        </div>}
        <Advice facts={facts} slot={slot} view={view} open={open} />
        <Node mode={mode} number={1} done status="已定" summary={topic}>
          <p>{topic}</p>
          <small>{displayDate(slot.plannedOn)} · {slot.direction || '来自已采用的计划'} · {PLATFORMS[platform].name}</small>
        </Node>
        <Node mode={mode} number={2} done={packaged} summary={draft.title || '还没定标题'}
          status={changed ? '未保存' : latest.copyVersion ? `第 ${latest.copyVersion} 版` : '待保存'}>
          <label>标题<input ref={titleField} aria-label="标题" readOnly={readOnly} maxLength={160} value={draft.title}
            placeholder="写一个标题，或从标题提案中选一条" onChange={e => edit({ title: e.target.value })} /></label>
          <small>封面 · 暂未开放</small>
          <label>简介<textarea aria-label="简介" readOnly={readOnly} maxLength={5000} rows={3} value={draft.description}
            placeholder="读者能从这条作品里带走什么？" onChange={e => edit({ description: e.target.value })} /></label>
          <div className={s.actions}>
            {!locked && <button disabled={readOnly || !patch} onClick={() => save('copy')}>保存标题和简介</button>}
            {latest.copyVersion > 0 && <VersionHistory source={{ businessId: facts.businessId, workItemId, latest: savedCopy }} />}
          </div>
        </Node>
        <Node mode={mode} number={3} done={written}
          summary={(simulatedScript ? '模拟脚本 · ' : '') + (draft.text || (script ? '自录视频 · 未附成片' : '还没有稿子'))}
          status={bodyUnavailable ? '缺少首稿' : draft.text !== latest.text ? '未保存' : latest.bodyVersion ? `第 ${latest.bodyVersion} 版` : '待保存'}>
          {slot.platforms.includes('youtube') && <p>YouTube · 自录视频 · 未附成片</p>}
          {simulatedScript && <p className={s.note}>首稿来源 · 模拟脚本（模板练习，未附成片）</p>}
          {bodyUnavailable && (locked || !slot.platforms.includes('youtube'))
            ? <p className={s.note}>还没有可追溯的口播首稿，无法改稿或模拟发布。{!locked && '可先保存标题和简介。'}</p>
            : bodyUnavailable ? <FirstScript businessId={facts.businessId} workItemId={workItemId} slotId={slot.id}
              disabled={readOnly} reload={reload} /> : <>
            <label>正文<textarea aria-label="正文" rows={8} readOnly={readOnly} maxLength={20000} value={draft.text}
              placeholder="先写一句开场…" onChange={e => edit({ text: e.target.value })} /></label>
            <div className={s.actions}>
              {!locked && <button disabled={readOnly || !draft.text.trim() || !latest.title || changed || !bodyChanged}
                onClick={() => save('body')}>保存正文</button>}
              {!locked && savedBody && latest.title && <ManuscriptCompare modified={modified}
                key={[savedBody.id, latest.copyVersion, modified].join(':')} businessId={facts.businessId} workItemId={workItemId}
                manuscript={savedBody} copy={savedCopy} disabled={readOnly} saved={savedManuscript} saving={setSaving} reconcile={reconcile} />}
              {savedBody && <VersionHistory source={{ versions: [...versions, ...savedHere], latest: savedBody, script }} />}
              {!locked && (!latest.title || changed) && <small>请先保存上面的标题和简介。</small>}
            </div>
          </>}
        </Node>
        <Node mode={mode} number={4} status="未开放" summary={script ? '自录可跳过' : '图文不需要分镜'} />
        <Node mode={mode} number={5} status="未开放" summary={script ? '本次自己录制' : '图文不需要录制'} />
        <Node mode={mode} number={6} done={!!publication} status={publication?.simulated ? '模拟成功' : publication ? '已发布' : '待发布'}
          summary={`${PLATFORMS[platform].name} · 计划 ${displayDate(slot.plannedOn)}`}>
          <p>{PLATFORMS[platform].name} · 计划 {displayDate(slot.plannedOn)} · {script ? '自录视频 · 未附成片' : '图文'}</p>
          {publication ? <p>{publication.simulated ? '已模拟发布，不计入实绩。' : '作品已发布。'}</p> :
            <p>{canContinue ? '稿件已保存，去排期核对版本。只做模拟发布，不扣积分。' : '先保存标题、简介和正文，再去排期预览。'}</p>}
        </Node>
        <Node mode={mode} number={7} done={!!reviewed} status={reviewed ? '已复盘' : ''} summary={publication ? '查看这条作品的复盘' : '发布后查看'}>
          <p>{publication?.simulated ? '模拟复盘只用于练习，没有真实效果数据。' : '完成模拟发布后，在这里查看练习建议。'}</p>
        </Node>
      </CanvasView>
      <WorkDock active={active} topic={topic} platform={PLATFORMS[platform].name} account={view.brand.name} script={script}
        draft={draft} modified={modified} simulated={simulatedScript} locked={!!locked} disabled={readOnly}
        choose={title => { collapse([]); edit({ title }); titleField.current?.focus(); }} />
    </div>
    <footer className={c.footer}>
      <small>{progress}</small>
      <DraftButton picker={calendar} businessId={facts.businessId} workItemId={workItemId} day={slot.plannedOn} readOnly={historyOnly} label="日历草案" />
      {storageIssue && <span role="alert">浏览器未能暂存草稿，请在离开前保存。</span>}
      {issue && <span role="alert">{issue}</span>}
      <small role="status">{saving ? '保存中…' : status}</small>
      {publication?.simulated ? <button className={s.next} onClick={() => open('review', slot.id, platform)}>查看复盘</button>
        : locked ? <button onClick={() => open('works')}>回到作品列表</button>
          : !canContinue ? (!saving && <strong>{nextHint}</strong>)
          : <button className={s.next} onClick={() => open('schedule', slot.id)}>
          下一步：模拟发布 <ArrowRight size={15} /></button>}
    </footer>
  </section>;
}
