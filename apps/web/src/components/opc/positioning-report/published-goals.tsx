/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
"use client";
import { reportTopics, type PlanTopic } from '@repo/api/src/shared/firstPlanDates';
import Link from 'next/link';
import { Plan as PlanReads } from '@/components/workspace-v3/plan-reads';
import { AccountReads, useDelayedRefresh } from '@/components/workspace-v3/account-reads';
import { workspaceHref } from '@/components/workspace-v3/workspace-url';
import { useContext, useState } from 'react';
import { trpc } from '@/trpc/client';
import { localDate, type GrowthPlatform } from '@repo/api/src/shared/growth';
import { reportPlatform } from './auto-account';
import { PLATFORM_IDS, isPlatformId } from '@/components/workspace-v3/platforms';
import { FirstGoal } from '@/components/workspace-v3/positioning/first-goal';
import type { Rate } from '@/components/workspace-v3/positioning/cadence';
import { FirstPlan } from '@/components/workspace-v3/positioning/first-plan';
import { savedFormalStrategy, type FormalReport } from './saved-report';

export function planSource(report: FormalReport) {
  if (!report?.available || !report.id) return null;
  const saved = savedFormalStrategy(report);
  if (!saved || saved.textEdited.some(field => ['platforms', 'content', 'topics'].includes(field))) return null;
  const { platforms, content, topics } = saved.data.data;
  if (!Array.isArray(platforms) || !Array.isArray(topics) || !Array.isArray(content?.pillars)) return null;
  const main = platforms.filter(p => p?.role === 'main');
  const platform = main.length === 1 && typeof main[0]?.platform === 'string' ? reportPlatform({ platforms: main }, PLATFORM_IDS) : null;
  const directions = [...new Set(content.pillars.flatMap(d => typeof d === 'string' && d.trim() ? [d.trim()] : []))];
  const usable = reportTopics(topics, directions);
  const first = usable[0];
  if (!platform || !isPlatformId(platform) || !directions.length || !first) return null;
  if (first.pillar) directions.unshift(...directions.splice(directions.indexOf(first.pillar), 1));
  return { platform, directions, firstTitle: first.title, topics: usable, positioningVersionId: report.id };
}

type Canvas = 'goal' | 'plan';
type Source = Omit<NonNullable<ReturnType<typeof planSource>>, 'topics'> & { topics?: PlanTopic[]; platforms?: GrowthPlatform[] };
type Brand = { businessId: string; name: string; currentSourceVersionId: string | null; isArchived: boolean; drafts: { draftId: string }[] };

export function currentBrand(brands: Brand[], draftId: string, version: string) {
  const matches = brands.filter(b => !b.isArchived && b.currentSourceVersionId === version && b.drafts.some(d => d.draftId === draftId));
  return matches.length === 1 ? matches[0] : undefined;
}

export function PublishedGoals({ draftId, report, busy }: { draftId: string; report: FormalReport; busy: boolean }) {
  const source = planSource(report);
  if (!report?.available || !report.id) return null;
  return <ConfirmedPlan key={draftId + report.id} draftId={draftId} source={source} busy={busy}/>;
}

// This value survives a failed read, but is discarded with the report version.
type Amounts = Partial<Record<GrowthPlatform, string>>;
type Draft = { value: Amounts; change: (value: Amounts) => void };
const fresh = { refetchOnMount: 'always', retry: false, refetchOnWindowFocus: 'always' } as const;
export function ConfirmedPlan({ draftId, source, busy, canvas }: {
  draftId: string; source: Source | null; busy: boolean; canvas?: Canvas;
}) {
  const access = trpc.workspaceV3.access.useQuery(undefined, { ...fresh, refetchInterval: q => q.state.data?.enabled ? 60_000 : false });
  const enabled = access.isFetchedAfterMount && !access.isError && access.data?.enabled === true;
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState<Amounts>({});
  if (!enabled) return null;
  if (!source) return <p>这份定稿暂时无法生成首月计划。需要一个支持的主平台、内容方向和首条选题。</p>;
  return open || canvas
    ? <BrandPlan draftId={draftId} source={source} busy={busy} draft={{ value: amount, change: setAmount }} canvas={canvas} />
    :
    <button type="button" className="min-h-11 underline" onClick={() => setOpen(true)} disabled={busy}>查看首月目标和计划</button>;
}

function BrandPlan({ draftId, source, busy, draft, canvas }: {
  draftId: string; source: Source; busy: boolean; draft: Draft; canvas?: Canvas;
}) {
  const utils = trpc.useUtils();
  const reads = useContext(AccountReads);
  const ownBrands = trpc.opc.businesses.useQuery(undefined, { ...fresh, enabled: !reads });
  const ownMember = trpc.user.getEntitlements.useQuery(undefined, { ...fresh, enabled: !reads });
  const businesses = reads?.brands ?? ownBrands;
  const membership = reads?.membership ?? ownMember;
  const memberDelayed = useDelayedRefresh(membership);
  const brandsDelayed = useDelayedRefresh(businesses);
  if ((businesses.isError && !(canvas && brandsDelayed)) || (membership.isError && !(canvas && memberDelayed)))
    return <p role="alert" ref={revealNotice}>暂时无法核对账号或会员资格。
    <button onClick={() => { void businesses.refetch(); void membership.refetch(); }}>重试</button></p>;
  if (!businesses.isFetchedAfterMount || !membership.isFetchedAfterMount) return <p role="status">正在核对本次定位…</p>;
  const brand = currentBrand(businesses.data ?? [], draftId, source.positioningVersionId);
  if (!brand) return <p role="status">请打开当前品牌最新定稿的报告。</p>;
  if (!['pro', 'gold'].includes(membership.data?.level ?? '')) return <p role="status">订阅后可启用首月目标和计划。</p>;
  const stillCurrent = async () => {
    if (canvas) {
      const brands = await utils.client.opc.businesses.query();
      return currentBrand(brands, draftId, source.positioningVersionId)?.businessId === brand.businessId;
    }
    const result = await businesses.refetch();
    if (result.isError) return null;
    return currentBrand(result.data ?? [], draftId, source.positioningVersionId)?.businessId === brand.businessId;
  };
  return <Plan key={brand.businessId} brand={brand} source={source} busy={busy} draft={draft} stillCurrent={stillCurrent} canvas={canvas}/>;
}

function Plan({ brand, source, busy, draft, stillCurrent, canvas }: {
  brand: Brand; source: Source; busy: boolean; draft: Draft; canvas?: Canvas; stillCurrent: () => Promise<boolean | null>;
}) {
  const { businessId } = brand;
  // Keep the original preview and idempotency key together until the submitted plan is reconciled.
  const [submitted, setSubmitted] = useState<{ stageId: string; asOf: string; requestId: string }>();
  const [rate, setRate] = useState<Rate>('three');
  const [preview, setPreview] = useState(false);
  const utils = trpc.useUtils();
  const shared = useContext(PlanReads)?.query;
  const useShared = shared?.data?.businessId === businessId;
  const standalone = trpc.growth.summary.useQuery({ businessId }, { ...fresh, enabled: !useShared });
  const summary = useShared ? shared : standalone;
  const planDelayed = useDelayedRefresh(summary);
  const goal = trpc.growth.acceptGoals.useMutation({ retry: false });
  const slots = trpc.growth.saveSlots.useMutation({ retry: false });
  const [blocked, setBlocked] = useState<'positioning' | 'other'>();
  const [dateChanged, setDateChanged] = useState(false);
  const facts = summary.data;
  const reload = <button type="button" className="underline" onClick={() => window.location.reload()}>重新核对</button>;
  if (blocked === 'positioning') return <p role="alert" ref={revealNotice}>
    这份定位已更新或已被收回，本次目标未保存。请先核对最新定稿。如果没有可用定稿，可在目标页重新做一份定位。
    <a className="inline-flex min-h-11 items-center underline"
      href={workspaceHref({ businessId, tab: 'goals', platform: 'all' })}>核对当前品牌的最新定稿</a>
  </p>;
  if (blocked) return <p role="alert">会员资格、定位或计划已变化。{reload}</p>;
  if (summary.isError && !(canvas && planDelayed)) return <p role="alert" ref={revealNotice}>暂时读不到目标和计划，请重试。
    <button type="button" disabled={summary.isFetching} onClick={() => void summary.refetch()}>重试</button></p>;
  if (!summary.isFetchedAfterMount || !facts) return <p role="status">正在读取目标和计划…</p>;
  if (facts.businessId !== businessId) return null;
  const zone = facts.stage?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const day = localDate(facts.asOf, zone);
  const frozen = canvas && submitted && submitted.stageId === facts.stage?.id && !facts.stage.planRevision ? submitted : undefined;
  // Keep a failed check local to the modal. An error in the shared query unmounts the
  // whole workspace, dropping the pending command before the user can retry it.
  const refresh = async () => {
    if (!canvas || !facts?.stage) return summary.refetch();
    const data = await utils.client.growth.summary.query({ businessId });
    utils.growth.summary.setData({ businessId }, data);
    return { data, isError: false };
  };
  const save = async (write: () => Promise<unknown>) => {
    setDateChanged(false);
    // A foreground tab can cross midnight without a focus event. Read the server clock before either write.
    const [result, current] = await Promise.all([refresh(), facts.stage ? stillCurrent() : true]);
    const latest = result.data;
    if (result.isError || !latest || current === null) throw new Error('GROWTH_UNAVAILABLE');
    if (!current || latest.businessId !== businessId) {
      setBlocked('other');
      throw new Error('GROWTH_UNAVAILABLE');
    }
    if (latest.stage?.id !== facts.stage?.id || latest.stage?.revision !== facts.stage?.revision ||
        latest.stage?.planRevision !== facts.stage?.planRevision) return;
    if (localDate(latest.asOf, zone) !== day) {
      if (frozen) throw new Error('GROWTH_UNAVAILABLE');
      setDateChanged(true);
      return;
    }
    try {
      await write();
      if (canvas && !facts.stage) setPreview(true);
    } catch (error) {
      if (error instanceof Error && error.message === 'GROWTH_POSITIONING_REQUIRED') setBlocked('positioning');
      else if (error instanceof Error && /^GROWTH_(MEMBERSHIP_REQUIRED|NOT_FOUND|OFF|VERSION_CONFLICT)$/.test(error.message))
        setBlocked('other');
      else {
        const check = await refresh();
        if (check.data && localDate(check.data.asOf, zone) !== day) setDateChanged(true);
      }
      throw error;
    }
    const saved = await refresh();
    if (saved.isError || !saved.data) throw new Error('GROWTH_UNAVAILABLE');
  };
  const common = { ...source, businessId, summary: facts, subscribed: true };
  const disabled = busy || summary.isFetching || goal.isPending || slots.isPending;
  const first = <FirstPlan {...common} summary={frozen ? { ...facts, asOf: frozen.asOf } : facts}
    goalVersion={facts.goals.find(g => g.platform === source.platform)?.version ?? 0}
    modal={canvas ? { rate, setRate, open: preview, setOpen: setPreview, disabled, dateChanged } : undefined}
    save={input => save(() => {
      if (frozen && input.requestId !== frozen.requestId) throw new Error('GROWTH_VERSION_CONFLICT');
      if (canvas && !frozen) setSubmitted({ stageId: input.stageId, requestId: input.requestId, asOf: facts.asOf });
      return slots.mutateAsync(input);
    })} />;
  if (canvas && facts.stage) return first;
  return <fieldset ref={canvas ? revealGoal : undefined} className="min-w-0" disabled={disabled}>
    <legend>{brand.name} · {zone === 'Asia/Shanghai' ? '上海时间' : zone}</legend>
    <p>确认后会保存到这个品牌。不会扣积分、排期或发布。</p>
    {facts.stage ? first :
      <FirstGoal {...common} draft={draft} currentVersionId={brand.currentSourceVersionId} timeZone={zone}
        accept={input => save(() => goal.mutateAsync(input))}/>}
    {dateChanged && <p role="status" className="font-medium" ref={revealNotice}>
      日期已变化，请查看更新后的安排并再次确认。
    </p>}
    {facts.stage && <Link prefetch={false} className="inline-flex min-h-11 items-center underline"
      href={workspaceHref({ businessId, tab: 'goals', platform: 'all' })}>在工作区查看目标和计划</Link>}
  </fieldset>;
}

function revealGoal(node: HTMLFieldSetElement | null) {
  node?.scrollIntoView({ block: 'nearest' });
}

function revealNotice(node: HTMLParagraphElement | null) {
  node?.scrollIntoView({ block: 'center' });
}
