/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import type { ReactNode } from 'react';
import { PublishedGoals, planSource } from '@/app/(zh-hans)/app/positioning/[draftId]/published-goals';
import { savedFormalReport, savedFormalStrategy, type FormalReport } from '@/app/(zh-hans)/app/positioning/[draftId]/saved-report';
import { ReportView } from '@/components/chat-display/report-view/report-view';
import { trpc } from '@/trpc/client';
import { LocalPlan, localPosition } from './local-plan';
import { PositionStart } from '../position-start';
import { PositionCanvas } from '../position-start/canvas';
import panel from '../position-start/position.module.css';
import { PLATFORMS } from '../platforms';
import type { LoopPageProps } from '../loop-page';
import s from './goals.module.css';

export const fresh = { refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false } as const;

type Match = { local: ReturnType<typeof localPosition>; draftId: string; report: NonNullable<FormalReport>; busy: boolean };
type ReportProps = {
  drafts: { draftId: string }[];
  version: string;
  children: (match: Match) => ReactNode;
  missing?: ReactNode;
};

// The business list names its current version, but not the draft that produced it.
// Read only this brand's records, stopping at the first verified published match.
export function CurrentReport({ drafts, version, children, missing }: ReportProps): ReactNode {
  const [{ draftId }, ...rest] = drafts;
  const read = trpc.opc.read.useQuery({ draftId }, { ...fresh, gcTime: 0 });
  if (!read.isFetchedAfterMount) return <p role="status">正在读取定位…</p>;
  const draft = read.data;
  const report = draft?.report;
  if (!read.isError && draft?.draftId === draftId && draft.snapshot.state === 'published' &&
    report?.available && report.id === version) {
    return children({ draftId, report, local: localPosition(draft), busy: read.isFetching });
  }
  const fallback = read.isError ? <p role="alert">暂时读不到定位。
    <button className={s.link} onClick={() => void read.refetch()}>重试</button></p> : missing;
  return rest.length ? <CurrentReport key={rest[0].draftId} drafts={rest} version={version} missing={fallback}>
    {children}
  </CurrentReport> : fallback ?? <p>暂时没有可用的当前定稿，请核对定位是否已完成。</p>;
}

function Report({ draftId, report, local, busy, canPlan }: Match & { canPlan: boolean }) {
  if (local && report.id && !report.report?.generatedReport) {
    return <LocalPlan draftId={draftId} version={report.id} position={local} canPlan={canPlan} busy={busy} />;
  }
  const source = planSource(report);
  const saved = savedFormalStrategy(report);
  const body = savedFormalReport(true, report);
  const summary = saved?.data.data.summary;
  const audience = saved?.data.data.audience?.core;
  const current = (field: string, value?: string) =>
    saved && !saved.textEdited.includes(field) && typeof value === 'string' && value.trim() ? value : null;

  const titles = body?.split('\n').filter(line => /^##\s+/.test(line)).map(line => line.replace(/^##\s+/, ''));
  return <PositionCanvas current={canPlan && source ? 5 : 4} nodes={[
    current('audience', audience) && <p key="who">核心受众 · {audience}</p>,
    source && <p key="platform">主平台 · {PLATFORMS[source.platform].name}</p>,
    source && <section key="direction">
      <h3>{source.directions.join(' / ')}</h3>
      <p>第一条选题 · {source.firstTitle}</p>
    </section>,
    <section key="report">
      <small>定位已确认</small>
      <h3>30 秒看懂</h3>
      {current('summary', summary) && <p>{summary}</p>}
      {current('audience', audience) && <p>核心受众 · {audience}</p>}
      {source && <><p>主平台 · {PLATFORMS[source.platform].name}</p><p>内容方向 · {source.directions.join(' / ')}</p>
        <p>第一条选题 · {source.firstTitle}</p></>}
      {body && <details><summary>查看定位定稿 · 目录与完整报告</summary>
        <ol>{titles?.map((title, i) => <li key={i}>{title}</li>)}</ol>
        <ReportView body={body} hideOverview data={saved?.data} editedFields={saved?.textEdited} /></details>}
    </section>,
    canPlan && <section key="plan">
      <h3>目标和计划</h3>
      <PublishedGoals draftId={draftId} report={report} busy={busy} />
    </section>,
  ]} />;
}

export function Positioning({ facts }: Pick<LoopPageProps, 'facts'>) {
  const brands = trpc.opc.businesses.useQuery(undefined, fresh);
  if (brands.isError) return <p role="alert">暂时无法核对定位。
    <button className={s.link} onClick={() => void brands.refetch()}>重试</button></p>;
  if (!brands.isFetchedAfterMount) return <p role="status">正在核对这个账号的定位…</p>;
  const brand = brands.data?.find(row => row.businessId === facts.businessId && !row.isArchived);
  if (!brand?.currentSourceVersionId || !brand.drafts.length) return <PositionStart businessId={facts.businessId} />;
  return <section className={panel.canvas} aria-label="定位画布">
    <header><h2>梳理账号定位</h2><small>定稿后，安排第一个月的目标和计划</small></header>
    <CurrentReport key={brand.currentSourceVersionId} drafts={brand.drafts} version={brand.currentSourceVersionId}>
      {match => <Report {...match} canPlan={!facts.stage?.planRevision} />}
    </CurrentReport>
  </section>;
}
