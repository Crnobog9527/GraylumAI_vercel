/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { ReviewResult } from './publication-result';
import { metricName } from './plan';
import s from './delivery.module.css';

type Advice = NonNullable<ReviewResult['advice']>[number];
type Fact = Advice['facts'][number];
export const labels = { opening: '开头', ending: '结尾', title: '标题', cover: '封面', format: '形式', length: '长度', direction: '方向' };
const names: Record<string, string> = {
  views: '播放量', impressions: '展示次数', engage_rate: '互动率', comment_rate: '评论率', share_rate: '分享率', save_rate: '收藏率',
  impressions_ctr: '点击率', bounce_2s: '两秒跳出率', retain_3s: '三秒留存率', retain_5s: '五秒留存率', retain_30s: '三十秒留存率',
  avg_watch_seconds: '平均观看秒数', avg_watch_pct: '平均观看比例', complete_rate: '完播率', follow_rate: '关注率',
  profile_visit_rate: '主页访问率', results: '已有真实结果',
};
function comparison(f: Fact) {
  const fmt = (value: number) => ['views', 'impressions', 'results', 'avg_watch_seconds'].includes(f.name)
    ? value.toLocaleString('zh-CN') : value.toLocaleString('zh-CN', { style: 'percent', maximumFractionDigits: 2 });
  const from = f.source === 'user' ? '手填' : f.source === 'screenshot' || f.source === 'handbook' ? '截图' : '';
  const ref = f.source === 'handbook' ? '手册参考线' : '以往 ' + f.count + ' 条的中位数';
  return (from ? from + ' · ' : '') + names[f.name] + ' ' + fmt(f.value) + (f.median === null ? '' : '，' + ref + ' ' + fmt(f.median));
}
export function Evidence({ item }: { item: Advice }) {
  return <>{item.reason}
    {item.facts.map(f => <div key={f.name}>{comparison(f)}</div>)}
    {item.hint && <small>补一张后台截图能判断得更准</small>}
  </>;
}
export function AdviceOptions({ items, draft, pick }: { items: Advice[]; draft?: string; pick: (key: string) => void }) {
  return items.map((item, index) => item.variable && <label className={s.choice} key={item.key}>
    <input type="radio" name="part" checked={draft === item.key} onChange={() => pick(item.key)} />
    <span><small>{labels[item.variable]}{index === 0 && ' · 建议'}</small>
      <strong>{item.change}</strong><small>看哪个数：{metricName(item.metric)}</small>
    </span>
  </label>);
}
