/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import Link from 'next/link';
import { addDays, type GrowthSummary } from '@repo/api/src/shared/growth';
import { trpc } from '@/trpc/client';
import { PLATFORMS } from '../platforms';
import { displayDate } from '../display-date';
import type { PlatformScope } from '../workspace-types';

const fresh = { refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false } as const;

function ReportLink({ businessId, started }: { businessId: string; started: boolean }) {
  const brands = trpc.opc.businesses.useQuery(undefined, fresh);
  if (brands.isError) return <button type="button" onClick={() => void brands.refetch()}>重新读取定位</button>;
  if (!brands.isFetchedAfterMount) return <p role="status">正在核对定位…</p>;
  const brand = brands.data?.find(b => b.businessId === businessId && !b.isArchived);
  const draft = brand?.drafts.length === 1 && brand.drafts[0];
  const direct = brand?.currentSourceVersionId && draft;
  return <>
    <p>{started ? '计划还没确认。' : '还没有目标。'}在本账号的定位定稿页查看首月建议，确认后才会保存。</p>
    <Link prefetch={false} className="inline-flex min-h-11 items-center underline! underline-offset-4"
      href={direct ? `/app/positioning/${direct.draftId}#positioning-next-step` : '/app/positioning'}>
      {direct ? '打开定位定稿页' : '去定位页'}</Link>
  </>;
}

type Plan = Pick<GrowthSummary, 'businessId' | 'stage' | 'goals' | 'slots'>;

export function SavedPlan({ facts, scope }: { facts: Plan; scope: PlatformScope }) {
  const { stage, businessId } = facts;
  if (!stage) return <ReportLink businessId={businessId} started={false} />;
  const goals = facts.goals.filter(goal => scope === 'all' || goal.platform === scope);
  if (!goals.length) return <p>这个平台还没有目标。</p>;
  const slots = facts.slots.filter(slot => slot.state !== 'removed' && (scope === 'all' || slot.platforms.includes(scope)));
  return <div className="grid min-w-0 gap-4 [overflow-wrap:anywhere]">
    <p>{displayDate(stage.startsOn)} 至 {displayDate(addDays(stage.startsOn, 27))} ·
      {stage.timeZone === 'Asia/Shanghai' ? '上海时间' : stage.timeZone}</p>
    {goals.map(goal => {
      const platform = PLATFORMS[goal.platform];
      const unit = platform.reach === 'views' ? '播放' : '展示';
      return <section key={goal.platform}>
        <h3>{platform.name} · 四周{unit}目标 {goal.weeks.reduce((sum, n) => sum + n, 0).toLocaleString('zh-CN')} 次</h3>
        <ol className="grid grid-cols-2 gap-2 lg:grid-cols-4">{goal.weeks.map((n, i) =>
          <li key={i} className="rounded-lg bg-neutral-100 p-3 text-sm">
            第 {i + 1} 周 · {displayDate(addDays(stage.startsOn, i * 7))} 起
            <strong className="block text-lg tabular-nums">{n.toLocaleString('zh-CN')} 次</strong>
          </li>)}</ol>
      </section>;
    })}
    {slots.length ? <section>
      <h3>已确认的计划</h3>
      <ol className="divide-y">{slots.map(slot => <li key={slot.id} className="flex flex-wrap gap-x-4 py-2">
        <time className="tabular-nums" dateTime={slot.plannedOn}>{displayDate(slot.plannedOn)}</time>
        <span>{slot.title || slot.direction || '待复盘后确定方向'}</span>
        {slot.state === 'skipped' && <span>已跳过</span>}
      </li>)}</ol>
    </section> : stage.planRevision === 0 ? <ReportLink businessId={businessId} started /> : <p>当前没有安排。</p>}
  </div>;
}

export function CurrentPlan({ businessId, scope }: { businessId: string; scope: PlatformScope }) {
  const summary = trpc.growth.summary.useQuery({ businessId }, fresh);
  if (summary.isError || (summary.data && summary.data.businessId !== businessId)) return <p role="alert">
    暂时读不到目标和计划。<button type="button" className="underline" onClick={() => void summary.refetch()}>重试</button>
  </p>;
  if (!summary.isFetchedAfterMount || !summary.data) return <p role="status">正在读取目标和计划…</p>;
  return <SavedPlan facts={summary.data} scope={scope} />;
}
