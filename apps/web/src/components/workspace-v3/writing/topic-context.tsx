/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { savedFormalStrategy, type FormalReport } from '@/app/(zh-hans)/app/positioning/[draftId]/saved-report';
import { trpc } from '@/trpc/client';
import { reviewSources, slotName, type Slot } from '../delivery/plan';
import { CurrentReport, fresh } from '../goal-canvas/positioning';
import type { LoopPageProps } from '../loop-page';
import { PLATFORMS } from '../platforms';
import type { PlatformId } from '../workspace-types';
import { suggestions } from './model';
import s from './writing.module.css';

type Context = Pick<LoopPageProps, 'facts' | 'open' | 'view'> & { slot: Slot };

export function Advice({ facts, view, slot, open }: Context) {
  return suggestions(facts, slot, view.platform).map(t => {
    const pub = !t.sourceDeleted && facts.publications.find(p =>
      p.id === t.publicationId && p.platform === t.platform && p.state === 'published');
    const source = pub && facts.slots.find(row => row.state === 'taken' && row.workItemId === pub.workItemId
      && row.platforms.includes(t.platform));
    const canOpen = source && pub && pub.simulated &&
      reviewSources(facts, t.platform).find(row => row.source.id === source.id)?.pub.id === pub.id;
    const metric = t.metric === 'views' ? '播放量' : t.metric === 'impressions' ? '展示次数' : t.metric;
    return <div className={s.note} key={t.id}>
      <small>上次复盘，这次试试</small>
      <p><b>{t.change}</b></p>
      {!t.sourceDeleted && <p>观察指标 · {metric}</p>}
      <p>{PLATFORMS[t.platform].name} · {source ? `《${slotName(source)}》` : t.sourceDeleted ? '来源作品已删除' : '来源作品暂不可用'}</p>
      {pub && pub.simulated && <p>模拟发布 · 练习建议，未看成片，没有真实效果数据。</p>}
      {canOpen && <button onClick={() => open('review', source.id, t.platform)}>查看来源复盘</button>}
    </div>;
  });
}

const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';

function Reasons({ audience, tests, watch }: { audience?: string; tests?: string; watch?: string }) {
  return <dl className={s.reasons}>
    <dt>做了有什么好处</dt>
    <dd>{tests ? `可以验证「${tests}」` : '暂未找到这条选题的试验依据'}</dd>
    <dt>给谁看</dt>
    <dd>{audience || '暂无可核对的受众资料'}</dd>
    {watch && <><dt>看哪个数</dt><dd>{watch}</dd></>}
  </dl>;
}

function ReportTopic({ report, title }: { report: FormalReport; title: string }) {
  const saved = savedFormalStrategy(report);
  if (!saved) return <Reasons />;
  const { topics, audience } = saved.data.data;
  const matches = !saved.textEdited.includes('topics') && Array.isArray(topics) && title.trim()
    ? topics.filter(topic => text(topic?.title) === title.trim()) : [];
  const match = matches.length === 1 ? matches[0] : null;
  const core = !saved.textEdited.includes('audience') && text(audience?.core);
  return <Reasons tests={text(match?.tests)} watch={text(match?.watch)}
    audience={text(match?.forWhom) || (core ? `账号核心受众 · ${core}` : '')} />;
}

export function TopicBasis({ facts, platform, title }: Pick<Context, 'facts'> & { platform: PlatformId; title: string }) {
  const membership = trpc.user.getEntitlements.useQuery(undefined, fresh);
  const brands = trpc.opc.businesses.useQuery(undefined, fresh);
  if (membership.isError || !membership.isFetchedAfterMount || !['pro', 'gold'].includes(membership.data?.level ?? '')) return null;
  if (brands.isError) return <p role="alert">暂时无法核对定位。<button onClick={() => void brands.refetch()}>重试</button></p>;
  if (!brands.isFetchedAfterMount) return <small>正在核对定位…</small>;
  const version = facts.goals.find(g => g.platform === platform)?.positioningVersionId;
  const brand = brands.data?.find(b => !b.isArchived && b.businessId === facts.businessId && b.currentSourceVersionId === version);
  if (!version || !brand?.drafts.length) return <Reasons />;
  return <CurrentReport key={version} drafts={brand.drafts} version={version} missing={<Reasons />}>
    {({ report, local }) => local ? <Reasons audience={local.audience} tests={local.goal} /> : <ReportTopic report={report} title={title} />}
  </CurrentReport>;
}
