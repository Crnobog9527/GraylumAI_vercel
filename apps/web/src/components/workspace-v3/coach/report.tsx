/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { reportBodyText } from '@repo/api/src/shared/reportData';
import { trpc } from '@/trpc/client';
import { runTurn } from '@/lib/turn-stream';
import { turnReportStatus, type TurnReport } from '@/components/opc/positioning-report/use-turn-report';
import { REPORT_UNCONFIRMED_NOTICE, reportFeeText, reportStartRefusal, reportView } from '@/components/opc/positioning-report/report-gen';
import { ReportDiagnosis } from '@/components/opc/positioning-report/report-diagnosis';
import type { ReportDocument } from '@/components/opc/positioning-report/report-document';
import { ReportDocumentPanel } from '@/components/opc/positioning-report/report-document-panel';
import { workspaceHref } from '../workspace-url';
import type { Draft, Identity } from './model';
import panel from '../position-start/position.module.css';
import s from './coach.module.css';

type Props = { id: Identity; draft: Draft; step: string; active: boolean; published: () => void };
// A refreshed business list drops published drafts from the start picker. Only resume the
// report opened in this tab, with every id checked against that list and the fresh document.
export const handoffKey = (actor: string) => 'coach-report:handoff:' + actor;
export function pendingHandoff(actor: string) {
  try { return sessionStorage.getItem(handoffKey(actor)); } catch { return null; }
}
export const handoffBinding = (id: Identity) => JSON.stringify([id.businessId, id.draftId, id.projectId, id.sessionId, id.roundId]);

const fresh = { refetchOnMount: 'always', retry: false, gcTime: 0 } as const;

export function CoachReport({ id, draft, step, active, published }: Props) {
  const { actor, businessId, draftId, sessionId, roundId, projectId } = id;
  const key = ['coach-report', actor, businessId, draftId, sessionId, roundId];
  const slot = key.join(':');
  useEffect(() => {
    sessionStorage.setItem(handoffKey(actor), handoffBinding(id));
  }, [actor, id]);
  const [pending, remember] = useState(() => sessionStorage.getItem(slot));
  const [asking, ask] = useState<number>();
  const [working, wait] = useState(false);
  const lock = useRef(false);
  const [notice, notify] = useState('');
  const report = useQuery({
    ...fresh, queryKey: key,
    queryFn: async (): Promise<TurnReport | null> => {
      const response = await fetch('/api/turn/report?' + new URLSearchParams({ sessionId, roundId }), { cache: 'no-store' });
      if (!response.ok) throw Error('unavailable');
      const result = await response.json();
      if (result.report !== null && !result.report?.requestId) throw Error('unavailable');
      return result.report;
    },
    refetchInterval: query => {
      const row = query.state.data;
      return !working && ((row && row.state !== 'closed') || pending) ? 3000 : false;
    },
  });
  const current = report.isFetchedAfterMount && !report.isError ? report.data : undefined;
  const status = current && turnReportStatus(current);
  useEffect(() => {
    if (pending && current?.requestId === pending) {
      if (sessionStorage.getItem(slot) === pending) sessionStorage.removeItem(slot);
      remember(null);
    }
  }, [current, pending, slot]);
  const offer = current === null || (current?.state === 'closed' && current.delivered === false);
  const enabled = !!offer && !working;
  const available = trpc.runtime.reportAvailable.useQuery(undefined, { ...fresh, enabled });
  const check = trpc.runtime.reportPreflight.useQuery({ sessionId, projectId, roundId }, { ...fresh, enabled });
  const price = available.data?.priceCredits;
  const canStart = enabled && active && !report.isFetching && !available.isFetching && !check.isFetching
    && available.isFetchedAfterMount && check.isFetchedAfterMount && !check.isError && !available.isError
    && available.data?.enabled && available.data.dailyRemaining !== 0 && price && check.data?.canGenerate;
  async function generate() {
    if (!canStart || !price || asking !== price || lock.current) return;
    lock.current = true;
    ask(undefined);
    wait(true);
    notify('');
    const requestId = pending || crypto.randomUUID();
    try {
      sessionStorage.setItem(slot, requestId);
      remember(requestId);
      let opened = false;
      const outcome = await runTurn({ kind: 'report', moduleId: draft.moduleId, requestId, projectId, sessionId, roundId,
        acceptedCredits: price, coach: { businessId, draftId, projectId, roundId, version: draft.snapshot.steps[step]!.version } },
      event => { if (event.type === 'opened') opened = true; });
      const refused = outcome.state === 'refused' && outcome.status < 500 && outcome.status !== 408 ? outcome.code :
        !opened && outcome.state === 'finished' && outcome.last.type === 'error' ? outcome.last.code : undefined;
      if (refused && refused !== 'TURN_REQUEST_REPLAYED') {
        if (sessionStorage.getItem(slot) === requestId) sessionStorage.removeItem(slot);
        remember(null);
        const { text } = reportStartRefusal(new Error(refused));
        notify(text === REPORT_UNCONFIRMED_NOTICE ? '报告请求未获准，请核对账号和最新资料后再试。' : text);
      }
      await report.refetch();
    } catch { notify('暂时无法核对报告请求，请刷新检查。'); }
    finally { wait(false); lock.current = false; }
  }
  const retry = <button type="button" onClick={() => void report.refetch()}>只查报告结果</button>;
  if (working) return <p role="status">教练正在写报告… 离开后可以回来查看结果。</p>;
  if (current === undefined) return <p role="status">{report.isError ? <>暂时无法核对报告。{retry}</> : '正在核对报告…'}</p>;

  if (status && current) {
    if (current.state !== 'closed') return <p role="status">报告生成中…{retry}</p>;
    if (status.restricted && status.candidate) return <ReportDiagnosis value={status.diagnosis} refresh={async () => {
      const result = await report.refetch();
      return { data: result.isSuccess && result.data ? turnReportStatus(result.data) : null };
    }} />;
    if (status.candidate && status.body) return <Document key={status.executionId} finish={published} active={active}
      executionId={status.executionId}
      fee={status.fee?.state === 'refunded' ? (current.chargedCredits === 0 ? '报告实扣 0 积分。' : '') : reportFeeText(status.fee)} />;
    if (!offer) return <p>报告暂时无法使用。{retry}</p>;
  }
  const previous = status && reportView(status);
  const facts = check.data;
  return <section className={s.panel}>
    {pending && <p role="status">尚未查到本次报告结果，不会自动重发。可以只查结果，或核对报价后用原编号重试。{retry}</p>}
    {previous && <p>{previous.kind === 'report' ? previous.notices.join(' ') : '上次报告未完成。'} {current?.chargedCredits === 0
      ? '上次报告实扣 0 积分。' : status?.fee?.state === 'charged' && reportFeeText(status.fee)}</p>}
    {notice && <p role="alert">{notice}</p>}
    {available.isError || check.isError ? <button onClick={() => { void available.refetch(); void check.refetch(); }}>重新核对报价与来源</button>
      : !available.data || !facts ? <p>正在核对对标记录和报价…</p>
      : !available.data.enabled || !price ? <p>暂时无法生成报告，已确认的内容会保留。</p>
      : available.data.dailyRemaining === 0 ? <p>今天的免费报告名额已满，请明天再来。</p>
      : !facts.canGenerate ? <p>目前核实 {facts.qualified} 个合格对标，未达到 {facts.required} 个。请重新核对对标来源。
        <button onClick={() => void check.refetch()}>重新核对</button></p>
      : <>
        <p>三步已确认。根据你的笔记和 {facts.qualified} 个合格对标写报告。
          {facts.qualified < facts.required && '对标样本不足，结论仅供参考。'}生成后还可以修改，定稿需要另行确认。</p>
        {available.data.pricingV2 && available.data.dailyRemaining != null && <p>免费范围包含诊断、理由和一条只读选题。</p>}
        {asking === price && active ? <div className={s.update}>
          <p>生成这份报告将消耗 {price} 积分，确认继续吗？</p>
          <button type="button" className={s.primary} disabled={!canStart} onClick={generate}>确认生成 · {price} 积分</button>
          <button type="button" onClick={() => ask(undefined)}>取消</button>
        </div> : <button type="button" disabled={!canStart} className={s.primary} onClick={() => ask(price)}>
          {pending ? '重试同一请求' : current ? '重新生成' : '生成完整报告'} · {price} 积分</button>}
      </>}
  </section>;
}

function Document({ finish, executionId, active, fee }: { finish: () => void; executionId: string; active: boolean; fee: string | null }) {

  const member = trpc.user.getEntitlements.useQuery(undefined, fresh);
  const allowed = member.isFetchedAfterMount && !member.isError && ['pro', 'gold'].includes(member.data?.level ?? '');
  const read = trpc.runtime.reportDocument.useQuery({ executionId }, { ...fresh, enabled: allowed });
  const doc = read.data as ReportDocument | undefined;
  const [actions, setActions] = useState<HTMLDivElement | null>(null);
  const details = useRef<HTMLDetailsElement>(null);
  if (member.isError || read.isError) return <button onClick={() => void (member.isError ? member.refetch() : read.refetch())}>重新核对报告</button>;
  if (!member.isFetchedAfterMount) return <p>正在核对会员资格…</p>;
  if (!allowed) return <p>订阅后可查看完整报告。</p>;
  if (!read.isFetchedAfterMount || doc?.executionId !== executionId) return <p>正在核对报告版本…</p>;
  const lines = reportBodyText(doc.body).split('\n');
  const summary = doc.strategy && !doc.strategy.textEdited.includes('summary') && doc.strategy.data.data.summary;
  return <>
    <div className={panel.brief}><h3>30 秒看懂</h3>
      <p className={panel.statement}>{summary || lines.find(line => line.trim() && !line.startsWith('#'))?.slice(0, 200)}</p>
      <small>{fee}</small>
    </div>
    <details ref={details}><summary>目录与完整报告</summary>
      <ol>{lines.filter(line => /^##\s+/.test(line)).map((line, index) => <li key={index}>{line.slice(3)}</li>)}</ol>
      <ReportDocumentPanel executionId={executionId} fallbackBody={doc.body} generatedComplete busy={!active}
        actions={actions} onTopics={finish} onWorkspaceSaved={finish} onFinalized={finish}
        onEdit={() => { if (details.current) details.current.open = true; }} />
    </details>
    <div hidden={!active} ref={setActions} className={s.links} />
    {active && doc.finalized && <button type="button" onClick={finish}>核对定稿并进入目标页</button>}
  </>;
}

export function GoalHandoff({ id }: { id: Identity }) {
  const { businessId, draftId } = id;
  const { client } = trpc.useUtils();
  const [attempt, retry] = useState(0);
  const [failed, fail] = useState(false);
  useEffect(() => {
    let current = true;
    void Promise.all([
      client.opc.businesses.query(), client.opc.read.query({ draftId }), client.user.getUserProfile.query(),
    ]).then(([brands, saved, profile]) => {
      if (!current) return;
      const version = brands.find(b => b.businessId === businessId && !b.isArchived && b.drafts.some(d => d.draftId === draftId))?.currentSourceVersionId;
      if (profile.id !== id.actor || !version || saved.draftId !== draftId || saved.roundId !== id.roundId
        || saved.projectId !== id.projectId || saved.sessionId !== id.sessionId || saved.conversationDeleted || saved.snapshot.state !== 'published'
        || !saved.report?.available || saved.report.id !== version) throw Error('changed');
      if (pendingHandoff(id.actor) === handoffBinding(id)) sessionStorage.removeItem(handoffKey(id.actor));
      window.location.replace(workspaceHref({ businessId, tab: 'goals', platform: 'all' }));
    }).catch(() => { if (current) fail(true); });
    return () => { current = false; };
  }, [client, attempt, businessId, draftId, id]);
  return <div className={s.panel} role="status">{failed ? <>
    暂时无法确认目标页使用的定位版本。请重新核对。
    <button onClick={() => { fail(false); retry(n => n + 1); }}>核对定稿并进入目标页</button>
  </> : '正在核对定稿和目标页…'}</div>;
}
