/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { metricName, coverNote, reviewSources, slotName, type Slot } from '../delivery/plan';
import type { LoopPageProps } from '../loop-page';
import { PLATFORMS } from '../platforms';
import type { PlatformId } from '../workspace-types';
import type { Brief } from './directory-brief';
import { suggestions } from './model';
import s from './writing.module.css';

type Context = Pick<LoopPageProps, 'facts' | 'open' | 'view'> & { slot: Slot };

export function Advice({ facts, view, slot, open }: Context) {
  return suggestions(facts, slot, view.platform).map(t => {
    const pub = !t.sourceDeleted && facts.publications.find(p =>
      p.id === t.publicationId && p.platform === t.platform && p.state === 'published');
    const source = pub && facts.slots.find(row => row.state === 'taken' && row.workItemId === pub.workItemId
      && row.platforms.includes(t.platform));
    const canOpen = source && pub && (pub.simulated || process.env.NODE_ENV === 'development') &&
      reviewSources(facts, t.platform).find(row => row.source.id === source.id)?.pub.id === pub.id;
    const metric = metricName(t.metric);
    return <div className={s.note} key={t.id}>
      <small>上次复盘，这次试试</small>
      <p><b>{t.change}</b></p>
      {t.variable === 'cover' && <p>{coverNote}</p>}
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
    {tests && <><dt>做了有什么好处</dt><dd>可以验证「{tests}」</dd></>}
    <dt>给谁看</dt>
    <dd>{audience || '暂无可核对的受众资料'}</dd>
    {watch && <><dt>看哪个数</dt><dd>{watch}</dd></>}
  </dl>;
}

export function TopicBasis({ brief, facts, platform, title }: Pick<Context, 'facts'> & { brief: Brief; platform: PlatformId; title: string }) {
  const version = facts.goals.find(g => g.platform === platform)?.positioningVersionId;
  if (!version || version !== brief.version) return <Reasons />;
  if (brief.local) return <Reasons audience={brief.local.audience} />;
  const matches = brief.topics.filter(topic => text(topic.title) === title.trim());
  const match = matches.length === 1 ? matches[0] : null;
  return <Reasons tests={text(match?.tests)} watch={text(match?.watch)}
    audience={text(match?.forWhom) || (brief.audience ? `账号核心受众 · ${brief.audience}` : '')} />;
}
