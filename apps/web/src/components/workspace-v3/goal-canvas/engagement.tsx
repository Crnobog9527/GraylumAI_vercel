/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { GrowthSummary, PlatformProgress } from '@repo/api/src/shared/growth';
import s from './goals.module.css';

const initial = [0.04, 0.004, 0.0047];
const metrics = ['likes', 'comments', 'shares'] as const;
const labels = ['点赞', '评论', '转发'];
type Goal = Pick<PlatformProgress, 'platform' | 'target'>;

export function engagementFor(goals: Goal[], entries: GrowthSummary['engagement']) {
  const rows = goals.map(({ platform, target }) => {
    const post = entries?.find(e => e.platform === platform);
    const rates = post?.rates ?? (platform === 'x' ? null : initial);
    return { target, post, rates };
  });
  const counted = rows.filter(row => row.rates);
  const shown = counted.length ? counted : rows;
  const notes = new Set<string>(counted.map(row => row.post?.rates ? '按你最近的作品算' : '起步估算'));
  if (counted.length && counted.length < rows.length) notes.add('不含 X');
  const values = metrics.map((metric, i) => ({
    label: labels[i],
    actual: shown.some(row => row.post?.[metric] == null) ? null
      : shown.reduce((sum, row) => sum + (row.post?.[metric] ?? 0), 0),
    target: counted.length ? counted.reduce((sum, row) => sum + Math.round(row.target * row.rates![i]), 0) : null,
  }));
  return { values, note: [...notes].join(' · ') };
}

export function Engagement({ goals, entries }: { goals: Goal[]; entries: GrowthSummary['engagement'] }) {
  const { values, note } = engagementFor(goals, entries);
  return <div className={s.engagement}>
    {values.map(({ label, actual, target }) => <div key={label}>
      <small>{label}</small>
      <div>{actual === null ? '暂无数据' : actual.toLocaleString('zh-CN')}
        {target !== null && <small> / {target.toLocaleString('zh-CN')}</small>}</div>
      {target !== null && <span className={s.track}><i style={{ width:
        (target && actual ? Math.min(100, 100 * actual / target) : 0) + '%' }} /></span>}
    </div>)}
    <small>互动仅供参考{note && ' · ' + note}</small>
  </div>;
}
