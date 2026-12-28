/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { ConfirmedPlan, planSource } from '@/app/(zh-hans)/app/positioning/[draftId]/published-goals';
import { savedFormalReport, savedFormalStrategy, type FormalReport } from '@/app/(zh-hans)/app/positioning/[draftId]/saved-report';
import { ReportView } from '@/components/chat-display/report-view/report-view';
import { trpc } from '@/trpc/client';
import { useGoalReads } from '../account-reads';
import { PlatformPosition } from '../platform-position';
import { needsReconfirmation } from '../platform-position/goals';
import { LocalPlan } from './local-plan';
import { Reconfirm } from '../positioning/reconfirm';
import { isSimPositioning, localPosition } from '../position-start/simulation';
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

function SimulationReport({ show }: { show: () => ReactNode }) {
  const grant = trpc.firstLoop.access.useQuery(undefined, { ...fresh, gcTime: 0 });
  const profile = trpc.user.getUserProfile.useQuery(undefined, fresh);
  if (!grant.isFetchedAfterMount || !profile.isFetchedAfterMount || grant.isPending || profile.isPending)
    return <p>正在核对模拟权限…</p>;
  if (grant.isError || profile.isError) return <p role="alert">暂时无法核对模拟权限。
    <button className={s.link} onClick={() => void (grant.isError ? grant.refetch() : profile.refetch())}>重试</button></p>;
  if (!grant.data?.localSimulation || grant.data.actor !== profile.data?.id)
    return <p>当前账号没有模拟报告权限。</p>;
  return show();
}

// The business list names its current version, but not the draft that produced it.
// Read only this brand's records, stopping at the first verified published match.
export function CurrentReport({ drafts, version, children, missing }: ReportProps): ReactNode {
  const [{ draftId }, ...rest] = drafts;
  const read = trpc.opc.read.useQuery({ draftId }, { ...fresh, gcTime: 0 });
  // A retry clears the error while loading. Keep an already confirmed missing draft mounted
  // on focus, but never offer account creation during a retry of a transient error.
  const notFound = read.isError && read.error?.data?.code === 'NOT_FOUND';
  const [missingId, setMissingId] = useState('');
  useEffect(() => {
    if (!read.isPending) setMissingId(notFound ? draftId : '');
  }, [draftId, notFound, read.isPending]);
  if (!read.isFetchedAfterMount || (read.isPending && missingId !== draftId)) return <p role="status">正在读取定位…</p>;
  const draft = read.data;
  const report = draft?.report;
  if (!read.isError && draft?.draftId === draftId && draft.snapshot.state === 'published' &&
    report?.available && report.id === version) {
    const show = () => children({ draftId, report, local: localPosition(draft), busy: read.isFetching });
    return isSimPositioning(draft) ? <SimulationReport show={show} /> : show();
  }
  // A later draft may still match. A temporary failure takes priority over a missing record in either order.
  let fallback = missing;
  if (read.isError) {
    if (notFound) {
      fallback ??= <p role="alert">这份定位已不可用，可能已被收回。</p>;
    } else {
      fallback = <p role="alert">暂时读不到定位。
        <button className={s.link} onClick={() => void read.refetch()}>重试</button></p>;
    }
  }
  return rest.length ? <CurrentReport key={rest[0].draftId} drafts={rest} version={version} missing={fallback}>
    {children}
  </CurrentReport> : fallback ?? <p>暂时没有可用的当前定稿，请核对定位是否已完成。</p>;
}

function Report({ draftId, report, local, busy, facts }: Match & Pick<LoopPageProps, 'facts'>) {
  const canPlan = !facts.stage?.planRevision && !(facts.positionAvailable && facts.stage && facts.stage.number > 1);
  const version = report.id;
  const reconfirm = version && facts.stage && facts.goals.some(g => needsReconfirmation(facts, g, version))
    ? <Reconfirm key={facts.stage.id + ':' + facts.stage.revision} facts={facts} version={version} busy={busy} /> : null;
  if (local && report.id && !report.report?.generatedReport) {
    return <LocalPlan draftId={draftId} version={report.id} position={local} canPlan={canPlan} hasGoal={!!facts.stage} reconfirm={reconfirm} busy={busy} />;
  }
  const source = planSource(report);
  const saved = savedFormalStrategy(report);
  const body = savedFormalReport(true, report);
  const summary = saved?.data.data.summary;
  const audience = saved?.data.data.audience?.core;
  const current = (field: string, value?: string) =>
    saved && !saved.textEdited.includes(field) && typeof value === 'string' && value.trim() ? value : null;

  const titles = body?.split('\n').filter(line => /^##\s+/.test(line)).map(line => line.replace(/^##\s+/, ''));
  const platformName = source && PLATFORMS[source.platform].name;
  return <PositionCanvas current={reconfirm || (canPlan && source) ? 5 : 4} complete={!canPlan && !reconfirm}
    planPending={!!facts.stage && canPlan && !!source && !reconfirm}
    results={[current('audience', audience), platformName, source?.directions.join(' / '), '已定稿']} nodes={[
    current('audience', audience) && <p key="who">核心受众 · {audience}</p>,
    source && <p key="platform">主平台 · {PLATFORMS[source.platform].name}</p>,
    source && <section key="direction">
      <h3>{source.directions.join(' / ')}</h3>
      <p>第一条选题 · {source.firstTitle}</p>
    </section>,
    <section key="report">
      <small>定位已确认</small>
      <div className={panel.brief}>
        <h3>30 秒看懂</h3>
        {current('summary', summary) && <p className={panel.statement}>{summary}</p>}
        {current('audience', audience) && <p>核心受众 · {audience}</p>}
        {source && <><p>主平台 · {platformName}</p><p>内容方向 · {source.directions.join(' / ')}</p>
          <p>第一条选题 · {source.firstTitle}</p></>}
      </div>
      {body && <details><summary>查看定位定稿 · 目录与完整报告</summary>
        <ol>{titles?.map((title, i) => <li key={i}>{title}</li>)}</ol>
        <ReportView body={body} hideOverview data={saved?.data} editedFields={saved?.textEdited} /></details>}
    </section>,
    reconfirm ?? (canPlan && <section key="plan">
      {!facts.stage && <h3>目标和计划</h3>}
      <ConfirmedPlan key={draftId + version} draftId={draftId} source={source} busy={busy} canvas={facts.stage ? 'plan' : 'goal'} />
    </section>),
  ]} />;
}

export function Positioning({ facts, canSwitch = false }: Pick<LoopPageProps, 'facts'> & { canSwitch?: boolean }) {
  const { brands } = useGoalReads();
  if (brands.isError) return <p role="alert">暂时无法核对定位。
    <button className={s.link} onClick={() => void brands.refetch()}>重试</button></p>;
  if (!brands.isFetchedAfterMount) return <p role="status">正在核对这个账号的定位…</p>;
  const brand = brands.data?.find(row => row.businessId === facts.businessId && !row.isArchived);
  if (!brand?.currentSourceVersionId) return <PositionStart businessId={facts.businessId} />;
  const unavailable = <PositionStart recovery={{ canSwitch, origin: brand.businessId }} />;
  return <section className={panel.canvas} aria-label="定位画布">
    <header><h2>梳理账号定位</h2><small>定稿后，安排第一个月的目标和计划</small>
      {facts.positionAvailable && <PlatformPosition key={brand.businessId} businessId={brand.businessId} />}
    </header>
    {brand.drafts.length ? <CurrentReport key={brand.currentSourceVersionId} drafts={brand.drafts}
      version={brand.currentSourceVersionId} missing={unavailable}>
      {match => <Report {...match} facts={facts} />}
    </CurrentReport> : unavailable}
  </section>;
}
