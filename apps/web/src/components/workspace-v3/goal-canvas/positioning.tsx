/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useState } from 'react';
import { PublishedGoals, planSource } from '@/app/(zh-hans)/app/positioning/[draftId]/published-goals';
import { savedFormalReport, savedFormalStrategy } from '@/app/(zh-hans)/app/positioning/[draftId]/saved-report';
import { ReportView } from '@/components/chat-display/report-view/report-view';
import { trpc } from '@/trpc/client';
import { PositionStart } from '../position-start';
import { PLATFORMS } from '../platforms';
import type { LoopPageProps } from '../loop-page';
import s from './goals.module.css';

export const fresh = { refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false } as const;

function Report({ draftId, version, canPlan }: { draftId: string; version: string; canPlan: boolean }) {
  const read = trpc.opc.read.useQuery({ draftId }, fresh);
  if (read.isError) return <p role="alert">暂时读不到定位。
    <button className={s.link} onClick={() => void read.refetch()}>重试</button></p>;
  if (!read.isFetchedAfterMount) return <p role="status">正在读取定位…</p>;
  const draft = read.data;
  const report = draft?.report;
  if (!draft || draft.draftId !== draftId || draft.snapshot.state !== 'published' ||
    !report?.available || report.id !== version) {
    return <p>这份定位不是本账号当前可用的定稿。</p>;
  }
  const source = planSource(report);
  const saved = savedFormalStrategy(report);
  const body = savedFormalReport(true, report);
  const summary = saved?.data.data.summary;
  const audience = saved?.data.data.audience?.core;
  const current = (field: string, value?: string) =>
    saved && !saved.textEdited.includes(field) && typeof value === 'string' && value.trim() ? value : null;

  return <div className={s.nodes}>
    <section>
      <small>01 · 定位已确认</small>
      <h3>账号怎么做</h3>
      {current('summary', summary) && <p>{summary}</p>}
      {current('audience', audience) && <p>核心受众 · {audience}</p>}
      {source && <p>主平台 · {PLATFORMS[source.platform].name}</p>}
      {body && <details><summary>查看定位定稿</summary>
        <ReportView body={body} data={saved?.data} editedFields={saved?.textEdited} /></details>}
    </section>
    {source && <section>
      <small>02 · 内容方向</small>
      <h3>{source.directions.join(' / ')}</h3>
      <p>第一条选题 · {source.firstTitle}</p>
    </section>}
    {canPlan && <section>
      <small>03 · 目标和计划</small>
      <PublishedGoals draftId={draftId} report={report} busy={read.isFetching} />
    </section>}
  </div>;
}

export function Positioning({ facts }: Pick<LoopPageProps, 'facts'>) {
  const brands = trpc.opc.businesses.useQuery(undefined, fresh);
  const [chosen, choose] = useState<string>();
  if (brands.isError) return <p role="alert">暂时无法核对定位。
    <button className={s.link} onClick={() => void brands.refetch()}>重试</button></p>;
  if (!brands.isFetchedAfterMount) return <p role="status">正在核对这个账号的定位…</p>;
  const brand = brands.data?.find(row => row.businessId === facts.businessId && !row.isArchived);
  if (!brand?.currentSourceVersionId || !brand.drafts.length) return <PositionStart businessId={facts.businessId} />;
  const draft = brand.drafts.length === 1 ? brand.drafts[0] : brand.drafts.find(row => row.draftId === chosen);
  return <section className={s.canvas} aria-label="定位画布">
    {brand.drafts.length > 1 && <label>选择定位记录
      <select value={draft?.draftId ?? ''} onChange={event => choose(event.target.value)}>
        <option value="">请选择</option>
        {brand.drafts.map((row, i) => <option key={row.draftId} value={row.draftId}>定位记录 {i + 1}</option>)}
      </select>
    </label>}
    {draft && <Report key={draft.draftId + brand.currentSourceVersionId}
      draftId={draft.draftId} version={brand.currentSourceVersionId} canPlan={!facts.stage?.planRevision} />}
  </section>;
}
