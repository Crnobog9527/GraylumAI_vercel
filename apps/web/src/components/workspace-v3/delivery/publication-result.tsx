/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { GrowthPublication } from '@repo/api/src/shared/growth';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@repo/api/src/root';
import { PlatformIcon } from '../platform-icon';
import { PLATFORMS } from '../platforms';
import s from './publication-result.module.css';

export type ReviewResult = NonNullable<inferRouterOutputs<AppRouter>['growth']['reviewResults']>[number];

const fmt = (n: number | null) => n === null ? '暂无数据' : n.toLocaleString('zh-CN');
const partNames = {
  opening: '开头', title: '标题', ending: '结尾', cover: '封面', length: '长度', topic: '选题',
  format: '形式', time: '发布时间', direction: '方向', other: '其他改动',
};
const unit = (row: ReviewResult) => row.platform === 'x' ? '展示' : '播放';

export function reachLabel(row: ReviewResult) {
  return fmt(row.reach) + (row.reach === null ? '' : ' 次' + unit(row));
}

export function evidence(row: ReviewResult) {
  if (row.reach === null) return '还没有读到' + unit(row) + '数据，先试一个改动。';
  return reachLabel(row) + (row.comments === null ? '，评论暂无数据。' : '，' + fmt(row.comments) + ' 条评论。')
    + '仅凭这些数字还看不出是哪一处起了作用。';
}

export function PublicationResult({ row, pub, title, zone, asOf }: {
  row: ReviewResult; pub: GrowthPublication; title: string; zone?: string; asOf: string;
}) {
  const date = pub.publishedAt && new Intl.DateTimeFormat('zh-CN', {
    timeZone: zone, year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(pub.publishedAt));
  const early = pub.publishedAt && Date.parse(asOf) - Date.parse(pub.publishedAt) < 7 * 86400000;
  const judgment = row.place !== null ? <>{'第 7 天' + unit(row) + '在同平台 ' + row.samples + ' 条里'}<span>排第 {row.place}</span></>
    : early ? '刚发布不满 7 天，先看累计数据' : row.day7 === null ? '缺少第 7 天的数据，暂时无法比较'
    : '再发几条才能比较';
  return <section className={s.top} data-first={row.place === 1 && row.reach !== null}>
    <div className={s.cover} aria-label="作品文字封面"><span>{title}</span></div>
    <div className={s.caption}>
      <small><PlatformIcon platform={row.platform} size={14} />
        <span>{PLATFORMS[row.platform].name} · {date ? <>{date} <span>发出</span></> : '日期待核'}</span>
      </small>
      <strong>{judgment}</strong>
      <p>{row.day7 === null ? '只看已读到的数据，未看成片。' :
        '第 7 天' + unit(row) + ' ' + fmt(row.day7) + ' 次。' + (row.place === null ? '同平台满 5 条可比作品才排名。' : '只比较相同天数的数据。')}</p>
    </div>
    <div className={s.total}>
      <strong className={row.reach === null ? undefined : s.arc}>{fmt(row.reach)}</strong><small>累计{unit(row)}</small>
    </div>
  </section>;
}

export function PublicationMetrics({ row }: { row: ReviewResult }) {
  const { attempt } = row;
  const source = row.manual ? '手动记录' : '平台提供';
  const saves = row.includesSaves ? '含收藏' : '不含收藏';
  const now = attempt?.metric === 'comments' && row.comments !== null ? '这条现在 ' + fmt(row.comments) + ' 条评论'
    : attempt?.metric === (row.platform === 'x' ? 'impressions' : 'views') && row.reach !== null
      ? '这条现在 ' + reachLabel(row) : '这条的观察指标暂无数据';
  const metrics = [
    [unit(row), source, fmt(row.reach), '发出后累计'],
    ['互动合计', '系统计算', fmt(row.interactions), '赞、评论、转发，' + saves],
    ['互动率', '系统计算', row.rate === null ? '暂无数据' : (row.rate * 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + '%',
      '互动 ÷ ' + unit(row) + '，' + saves],
    ['转发', source, fmt(row.shares), '评论 ' + fmt(row.comments)],
  ];
  return <>
    {attempt && <section className={s.attempt}>
      <small>这条采纳过的建议</small>
      <strong>改{partNames[attempt.variable]}</strong>
      <p>{now}，是否照做还未核实。同一做法已采纳 {attempt.adopted} 条，做过 3 条、另有 5 条可比才下结论。</p>
    </section>}
    <dl className={s.metrics}>
      {metrics.map(([label, from, value, detail]) => <div key={label}>
        <dt>{label} <small>{from}</small></dt><dd>{value}</dd><small>{detail}</small>
      </div>)}
    </dl>
  </>;
}
