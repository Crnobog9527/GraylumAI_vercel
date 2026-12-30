/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { BookOpen, X } from 'lucide-react';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@repo/api/src/root';
import { savedFormalStrategy } from '@/components/opc/positioning-report/saved-report';
import { MessageMarkdown } from '@/components/chat/MessageMarkdown';
import { isPlatformId, PLATFORMS } from '../platforms';
import { ReportExport } from '@/app/(zh-hans)/app/positioning/[draftId]/report-export-button';
import { ReportReader } from '@/components/chat-display/report-view/report-reader';
import { reportBodyText } from '@repo/api/src/shared/reportData';
import { ReportView } from '@/components/chat-display/report-view/report-view';
import { trpc } from '@/trpc/client';
import { createPortal } from 'react-dom';
import { Conversations, previewOn, useHasUnsent } from '../../assistant-preview/panel';
import { ReportCoach } from './report-coach';
import { AccountReads, useDelayedRefresh } from '../account-reads';
import { RestorePanel } from '../platform-position';
import s from './review.module.css';

type Api = inferRouterOutputs<AppRouter>['firstLoop']['fusionReview'];
type Target = { businessId: string; draftId: string; roundId: string };
type Choice = 'original' | 'revised';
const fresh = { gcTime: 0, staleTime: 0, retry: false, refetchOnMount: 'always', refetchOnWindowFocus: 'always' } as const;

// Only a lookup id and the unfinished choice indices belong on this browser. Never cache the report or opinions here.
function saved(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function remember(key: string, value: string) {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
}

function scopeName(platform: string | null) {
  return isPlatformId(platform) ? PLATFORMS[platform].name : platform || '品牌共用';
}

function Document({ body, strategy, original }: { body: string; strategy?: unknown; original?: boolean }) {
  const saved = savedFormalStrategy({ available: true, report: { generatedReport: { data: strategy } } });
  if (previewOn && original) return <>
    <ReportReader body={body} data={saved?.data} editedFields={saved?.textEdited}/>
    <ReportExport saved={{body,strategy:saved}}/>
  </>;
  return <ReportView body={body} data={saved?.data} editedFields={saved?.textEdited} />;
}

export function ReportHistory({ businessId }: { businessId: string }) {
  const initial = useContext(AccountReads);
  const check = trpc.firstLoop.access.useQuery(undefined, { ...fresh, enabled: !initial });
  const grant = initial?.grant ?? check;
  const delayed = useDelayedRefresh(grant);
  const profile = initial?.profile;
  const retained = useDelayedRefresh(profile ?? {isFetchedAfterMount:false,isError:false,error:null,data:null});
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, show] = useState(false);
  const entry = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const dismiss = useCallback(() => {
    returnFocus.current=true;
    show(false);
  },[]);
  useEffect(()=>{
    if (!open && returnFocus.current) {
      returnFocus.current=false;
      entry.current?.focus();
    }
  },[open]);
  const actor = grant.data?.actor;
  const verified = !previewOn || (profile?.isFetchedAfterMount && (!profile.isError || retained) && profile.data?.id === actor);
  const authorized = verified && grant.isFetchedAfterMount && (!grant.isError || (previewOn && delayed)) && grant.data?.localSimulation && actor;
  if (previewOn && open) {
    const owner = authorized && actor ? actor : undefined;
    return createPortal(<Conversations key={JSON.stringify([owner,businessId])}>
      <ReportPage dismiss={dismiss} actor={owner} businessId={businessId}/>
    </Conversations>,document.body);
  }
  if (!open && grant.isError) return <button ref={entry} className={s.entry} onClick={() => void grant.refetch()}>重试核对报告权限</button>;
  if (!authorized && !open) return null;
  return <>
    <button ref={entry} className={s.entry} onClick={() => { show(true); dialog.current?.showModal(); }}>
      <BookOpen size={15} />报告与评审
    </button>
    <dialog ref={dialog} aria-label="定位报告与评审" className={s.dialog} onClose={() => show(false)}>
      {open && (authorized && actor
        ? <History key={actor + businessId} actor={actor} businessId={businessId} close={() => dialog.current?.close()} />
        : <p role="alert">暂时无法核对报告权限。<button onClick={() => void grant.refetch()}>重试</button>
          <button onClick={() => dialog.current?.close()}>关闭报告</button></p>)}
    </dialog>
  </>;
}

function ReportPage({dismiss,actor,businessId}:{dismiss:()=>void;actor?:string;businessId:string}) {
  const unsent=useHasUnsent();
  const close=useCallback(()=>{
    if (!unsent || window.confirm('还有未发出或暂停的提问。关闭会丢弃这些内容，确定关闭吗？')) dismiss();
  },[unsent,dismiss]);
  useEffect(()=>{
    function escape(event:KeyboardEvent) {
      if(event.key==='Escape' && !event.defaultPrevented && !event.isComposing && event.keyCode!==229 && !event.repeat) close();
    }
    document.addEventListener('keydown',escape);
    return ()=>document.removeEventListener('keydown',escape);
  },[close]);
  const page=useRef<HTMLElement>(null);
  useEffect(()=>{
    const root=page.current!;
    const siblings=Array.from(document.body.children).filter((el):el is HTMLElement=>el instanceof HTMLElement && el!==root && !el.inert);
    siblings.forEach(el=>{el.inert=true;});
    root.focus();
    return ()=>{siblings.forEach(el=>{el.inert=false;});};
  },[]);
  return <section tabIndex={-1} aria-label="定位报告与评审" ref={page} className={s.dialog+' '+s.page}>
    {actor ? <History actor={actor} businessId={businessId} close={close}/>
      : <button onClick={close}>账号或权限已变化，关闭报告</button>}
  </section>;
}

function History({ actor, businessId, close }: { actor: string; businessId: string; close: () => void }) {
  const history = trpc.firstLoop.fusionReview.history.useQuery({ businessId }, fresh);
  const [selected, select] = useState('');
  const [restored, done] = useState(false);
  const rows = history.data?.rows ?? [];
  const groups = new Map<string | null, Set<string>>();
  for (const item of [...rows].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.draftId.localeCompare(b.draftId))) {
    const drafts = groups.get(item.platform) ?? new Set<string>();
    groups.set(item.platform, drafts.add(item.draftId));
  }
  function label(item: typeof rows[number]) {
    const drafts = groups.get(item.platform);
    return drafts && drafts.size > 1 ? '稿件 ' + ([...drafts].indexOf(item.draftId) + 1) + ' · ' : '';
  }
  const key = (roundId: string) => ['report-review', actor, businessId, roundId].join(':');
  const row = selected ? rows.find(r => r.roundId === selected) : rows[0];
  const [active, setActive] = useState('');
  const [failed, setFailed] = useState<string[]>([]);
  return <>
    <header><h2>定位报告与评审</h2><small>模拟修订仅供预览</small>
      <button aria-label="关闭报告" onClick={close}><X size={18} /></button></header>
    {restored ? <section className={s.reader}>
      <p role="status">原报告已恢复为新的品牌定稿，旧版本仍可查看。</p>
      <button onClick={close}>完成</button>
    </section> : history.isError ? <p role="alert">无法读取报告历史。<button onClick={() => void history.refetch()}>重试</button></p>
      : !history.isFetchedAfterMount ? <p role="status">正在查找历史报告…</p>
        : history.data?.actor !== actor ? <p role="alert">账号已变更，请重新打开。</p>
          : !rows.length ? <p>没有可查看的定稿报告。</p> : <div className={s.layout}>
            <nav aria-label="报告历史">{rows.map(item => <button key={item.roundId}
              aria-current={item === row ? 'page' : undefined} onClick={() => select(item.roundId)}>
              <b>{scopeName(item.platform)}</b>
              <strong>{label(item)}第 {item.version} 版</strong>
              {item.current && <span>当前定稿</span>}
              <small>开始于 {new Date(item.createdAt).toLocaleString('zh-CN', { hour12: false })}</small>
              {failed.includes(item.roundId) ? <span>模拟评审失败</span>
                : (active === item.roundId || saved(key(item.roundId))) && <span>查看模拟评审</span>}
            </button>)}</nav>
            {row ? <Reader version={row.version} onRestored={() => done(true)} key={row.roundId} actor={actor} storageKey={key(row.roundId)} close={close}
              onFailure={setFailed} target={{ businessId, draftId: row.draftId, roundId: row.roundId }}
              started={() => setActive(row.roundId)} />
              : <p role="alert">该版本已不可用，请选择其他报告。</p>}
          </div>}
  </>;
}

type ReaderProps = {
  version: number;
  onRestored: () => void; target: Target; storageKey: string; actor: string; started: () => void; close: () => void;
  onFailure: (update: (previous: string[]) => string[]) => void;
};

function Reader({ version, onRestored, target, storageKey, actor, started, close, onFailure }: ReaderProps) {
  const [chapter,selectChapter]=useState(0);
  const [reviewId, resume] = useState(() => saved(storageKey) ?? undefined);
  const [restoring, restore] = useState(false);
  const [rules, explain] = useState(false);
  const [problem, warn] = useState('');
  const [temporary, setTemporary] = useState(false);
  const lock = useRef(false);
  const start = trpc.firstLoop.fusionReview.simulate.useMutation({ retry: false });
  const read = trpc.firstLoop.fusionReview.report.useQuery({ ...target, reviewId }, fresh);
  const doc = read.data;
  const quote = doc?.quote;
  const failed = doc?.result?.state === 'failed';
  useEffect(() => {
    if (failed) onFailure(previous => previous.includes(target.roundId) ? previous : [...previous, target.roundId]);
  }, [failed, target.roundId, onFailure]);
  const recovered = doc?.result?.state === 'completed' ? doc.result.reviewId : undefined;
  useEffect(() => {
    if (recovered && recovered !== reviewId && doc?.actor === actor) remember(storageKey, recovered);
  }, [recovered, reviewId, storageKey, actor, doc?.actor]);

  async function begin() {
    if (!doc || !quote || lock.current || read.isFetching) return;
    lock.current = true;
    warn('');
    remember(storageKey, quote.requestId);
    try {
      const receipt = await start.mutateAsync({ ...target, versionId: doc.versionId,
        acceptedCredits: quote.credits, maxRounds: quote.maxRounds });
      setTemporary(!remember(storageKey, receipt.reviewId));
      started();
      resume(receipt.reviewId);
    } catch {
      if (saved(storageKey) === quote.requestId) {
        try { localStorage.removeItem(storageKey); } catch { /* An unavailable browser store is optional. */ }
      }
      warn('评审未能启动，请核对权限和最新报价后再试。');
      await read.refetch();
    } finally { lock.current = false; }
  }

  if (read.isError) return <div role="alert">无法读取{reviewId ? '原评审' : '该报告'}，请核对访问权限或重试。
    <button onClick={() => void read.refetch()}>重试</button>
    {reviewId && <button onClick={() => resume(undefined)}>只看报告</button>}</div>;
  if (!read.isFetchedAfterMount || !doc) return <div role="status">{reviewId ? '正在查回原评审…' : '正在读取报告…'}
    <button onClick={close}>先离开</button></div>;
  if (doc.actor !== actor || doc.draftId !== target.draftId || doc.roundId !== target.roundId)
    return <p role="alert">报告已变化，请重新打开。</p>;
  const canRestore = doc.canRestore && !doc.current && doc.platform === null;
  if (restoring && canRestore) return <section className={s.reader}>
    <RestorePanel key={doc.versionId} businessId={target.businessId} onSaved={onRestored}
      restore={{ sourceId: doc.versionId, draftId: target.draftId, cancel: () => restore(false) }}/>
  </section>;
  const restoreButton = canRestore && <button disabled={read.isFetching || start.isPending}
    onClick={() => restore(true)}>恢复这份原报告</button>;
  return <><section className={s.reader}>
    <div className={s.caption}><strong>{scopeName(doc.platform)} · {doc.current ? '当前定稿' : '历史报告'}</strong>
      {!reviewId && quote && <button aria-expanded={rules} onClick={() => explain(!rules)}>请评审团审阅</button>}</div>
    {problem && <p role="alert">{problem}</p>}
    {temporary && <p role="alert">浏览器未能保存任务编号，离开后无法自动查回。</p>}
    {reviewId ? <>
      {doc.result?.state === 'completed' ? <Choices target={target} reviewId={doc.result.reviewId} rows={doc.result.opinions}
        busy={read.isFetching} close={close} recheck={() => void read.refetch()} />
        : <p role="alert">模拟评审失败，没有生成可用的修订意见。原报告保持不变。</p>}
      <details open={failed}><summary>查看报告原文</summary>{restoreButton}<Document original body={doc.body} strategy={doc.strategy} /></details>
    </> : <>
      {restoreButton}
      {rules && quote && <section className={s.rules} aria-label="评审规则和报价">
        <h3>评审团怎么审</h3>
        <p>三位评审独立审阅，{quote.maxRounds === 2 ? '关键意见不一致时再讨论一轮，' : ''}由主笔汇总修订。每章用哪个版本由你决定。</p>
        <p>正式评审报价 <b>{quote.credits.toLocaleString('zh-CN')} 积分</b>。开始时冻结，生成可用修订稿才扣，失败全额退回。</p>
        <p>这次是模拟练习，实际扣费 0 积分。开始后可离开，在本浏览器重新打开这份报告就能查看结果。</p>
        <div className={s.actions}><button disabled={start.isPending} onClick={() => explain(false)}>先不用</button>
          <button className={s.primary} disabled={read.isFetching || start.isPending} onClick={() => void begin()}>
            {start.isPending ? '正在启动…' : '确认模拟评审'}</button></div>
      </section>}
      <Document original body={doc.body} strategy={doc.strategy} />
    </>}
  </section>
    {previewOn && <ReportCoach key={doc.versionId} actor={actor} brand={target.businessId}
      work={target.draftId} platform={doc.platform ?? 'shared'} source={doc.versionId} version={version}
      body={reportBodyText(doc.body)} index={chapter} select={selectChapter}/>}
  </>;
}

type Opinions = Extract<NonNullable<Api['report']['result']>, { state: 'completed' }>['opinions'];

function Choices({ target, reviewId, rows, busy, close, recheck }: {
  target: Target; reviewId: string; rows: Opinions; busy: boolean; close: () => void; recheck: () => void;
}) {
  const key = 'report-picks:' + reviewId;
  const [picks, pick] = useState(() => {
    const draft = saved(key) ?? '';
    return rows.map((_, i) => draft[i] === 'R' ? 'revised' as const : draft[i] === 'O' ? 'original' as const : null);
  });
  const [temporary, setTemporary] = useState(false);
  const preview = trpc.firstLoop.fusionReview.preview.useMutation({ retry: false, onError: recheck });
  const top = useRef<HTMLDivElement>(null);
  const shown = !!preview.data;
  useEffect(() => { if (shown) top.current?.scrollIntoView({ block: 'start' }); }, [shown]);
  function choose(index: number, value: Choice) {
    const next = picks.map((p, i) => i === index ? value : p);
    pick(next);
    setTemporary(!remember(key, next.map(v => v === 'revised' ? 'R' : v === 'original' ? 'O' : '-').join('')));
  }
  const choices = rows.flatMap(({ section }, i) => picks[i] ? [{ section, use: picks[i] }] : []);
  if (preview.data) return <>
    <div ref={top} className={s.preview}><b>模拟修订预览 · 采用 {preview.data.adopted.length} 章</b>
      <button onClick={() => preview.reset()}>返回取舍</button></div>
    {preview.data.adopted.length > 0 && <p>采用章节 · {preview.data.adopted.join('、')}</p>}
    <p>模拟修订不能定稿，未保存为新版本。图表和数据沿用原报告。</p>
    <Document body={preview.data.body} strategy={preview.data.strategy} />
  </>;
  return <>
    <h3>模拟评审意见 · 已选 {choices.length} / {rows.length}</h3>
    {rows.map((row, index) => <article key={row.section}>
      <h4>{row.section}</h4><p>{row.note}</p>
      <div className={s.compare}><div><small>原文</small><MessageMarkdown text={row.original.trim()} /></div>
        <div><small>模拟修订</small><MessageMarkdown text={row.revised.trim()} /></div></div>
      <div className={s.actions} role="group" aria-label={row.section}>
        {(['revised', 'original'] as const).map(use => <button key={use} disabled={preview.isPending}
          aria-pressed={picks[index] === use} onClick={() => choose(index, use)}>
          {use === 'revised' ? '采用修订版' : '保留原文'}</button>)}
      </div>
    </article>)}
    {temporary && <p role="alert">浏览器未能保存选择，离开后需重新选择。</p>}
    {preview.isError && <p role="alert">合成失败，未改变报告。请重新核对后再试。</p>}
    <footer className={s.actions}><button onClick={close}>稍后再看</button>
      <button className={s.primary} disabled={busy || preview.isPending || choices.length !== rows.length}
        onClick={() => preview.mutate({ ...target, reviewId, choices })}>合成修订预览</button></footer>
  </>;
}
