/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { ReactNode } from 'react';
import { Eye, Sparkles, UserRound } from 'lucide-react';
import { savedFormalReport, savedFormalStrategy, type FormalReport } from '@/app/(zh-hans)/app/positioning/[draftId]/saved-report';
import type { LocalPosition } from '../goal-canvas/local-plan';
import { CurrentReport, fresh } from '../goal-canvas/positioning';
import { trpc } from '@/trpc/client';
import type { LoopPageProps } from '../loop-page';
import { accountDisplayName, PLATFORMS } from '../platforms';
import s from './directory.module.css';

const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const list = (items: unknown) => Array.isArray(items) ? items.map(text).filter(Boolean) : [];

export function readBrief(report?: FormalReport, local?: LocalPosition | null) {
  const saved = savedFormalStrategy(report);
  const data = saved?.data.data;
  const current = (field: string) => saved && !saved.textEdited.includes(field);
  const position = current('positioning') && data?.positioning;
  const kit = current('accountKit') && data?.accountKit;
  const diffs = position && position.differentiators;
  const income = current('income') && data?.income;
  return {
    version: report?.id, local,
    body: savedFormalReport(true, report),
    line: local?.topic || text(position && position.statement) || text(current('summary') && data?.summary),
    bio: text(kit && kit.bio),
    audience: local?.audience || text(current('audience') && data?.audience?.core),
    difference: Array.isArray(diffs) ? diffs.map(d => text(d?.point)).filter(Boolean).join('、') : '',
    pillars: local ? [local.topic] : list(current('content') && data?.content?.pillars),
    income: income ? text(income.order) || [...list(income.active), ...list(income.passive)].join('、') : '',
    topics: current('topics') && Array.isArray(data?.topics) ? data.topics.filter(t => text(t?.title)) : [],
  };
}

export type Brief = ReturnType<typeof readBrief>;

type Props = { page: LoopPageProps; children: (brief: Brief) => ReactNode };

export function WithBrief(props: Props) {
  if (props.page.readOnly) return props.children(readBrief());
  return <PaidBrief {...props} />;
}

function PaidBrief({ page: { facts }, children }: Props) {
  const membership = trpc.user.getEntitlements.useQuery(undefined, fresh);
  const brands = trpc.opc.businesses.useQuery(undefined, fresh);
  // Do not mount editable controls and replace them as soon as the membership check returns.
  if (!membership.isFetchedAfterMount && !membership.isError) return <p role="status">正在核对会员资格…</p>;
  if (membership.isError || !['pro', 'gold'].includes(membership.data?.level ?? '')) {
    return children(readBrief());
  }
  if (!brands.isFetchedAfterMount) return <p role="status">正在核对定位…</p>;
  const brand = brands.data?.find(b => !b.isArchived && b.businessId === facts.businessId);
  const version = brand?.currentSourceVersionId;
  if (brands.isError || !version || !brand?.drafts.length) return children(readBrief());
  return <CurrentReport key={version} drafts={brand.drafts} version={version} missing={children(readBrief())}>
    {({ report, local }) => children(readBrief(report, local))}
  </CurrentReport>;
}

export function AccountBrief({ page, brief }: { page: LoopPageProps; brief: Brief }) {
  const { brand, platform } = page.view;
  const { audience, line, difference, pillars, income, body, local, bio } = brief;
  const name = platform === 'all' ? brand.name : accountDisplayName(brand.platforms.find(p => p.platform === platform)?.name || '', brand.name);
  return <section className={s.brief} aria-label="账号资料和定位">
    <div className={s.face}>
      <div className={s.profile}>
        <span aria-hidden="true">{Array.from(name)[0]}</span>
        <div><b title={name}>{name}</b><small>{platform === 'all' ? '账号定位' : PLATFORMS[platform].name}</small></div>
        {bio && <p title={bio}>{bio}</p>}
      </div>
    </div>
    <div className={s.summary}>
      <h2 title={line || undefined}>{line || (page.readOnly ? '查看历史安排' : '账号定位')}</h2>
      {body || local ? <details>
        <summary>查看完整定位</summary>
        <div>{local ? <>
          <b>模拟报告，内容不是真实分析</b>
          <p>目标 · {local.goal}</p><p>赛道与内容 · {local.topic}</p><p>人群 · {local.audience}</p>
          <p>平台 · {local.platform}</p><p>对标 · {local.reference}</p><p>投入与限制 · {local.limits}</p><p>已有条件 · {local.resources}</p>
        </> : body}</div>
      </details> : !page.readOnly && <button onClick={() => page.open('goals')}>查看账号定位</button>}
      {page.readOnly ? <p>订阅后可查看完整定位。</p> : <>
        <dl>
          <div><UserRound /><dt>给谁看</dt><dd>{audience || '待补充'}</dd></div>
          <div><Sparkles /><dt>和别人哪里不一样</dt><dd>{difference || '待补充'}</dd></div>
          <div><Eye /><dt>主打内容</dt><dd>{pillars.join('、') || '待补充'}</dd></div>
        </dl>
        <footer>怎么赚钱 <span title={income || undefined}>{income || '定位里暂未说明'}</span>{local && <small>模拟</small>}</footer>
      </>}
    </div>
  </section>;
}
