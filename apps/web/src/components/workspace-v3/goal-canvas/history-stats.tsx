/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { addDays, assertWeeks, goalProgress, platformActual, type HistoryDetail, type StageHeader } from '@repo/api/src/shared/growth';
import { PLATFORMS } from '../platforms';
import { formatGoal as fmt } from './adjustment';
import s from './goals.module.css';
import h from './history.module.css';

export function stamp(value: string, timeZone: string) {
  return new Date(value).toLocaleString('zh-CN', { timeZone, hour12: false, dateStyle: 'short', timeStyle: 'short' });
}
const number = (n: number | null) => n === null ? '未知' : fmt(n);
const unit = (metric: string) => metric === 'views' ? '播放' : '展示';

function Stats({ data }: { data: HistoryDetail }) {
  const { stage, connections } = data;
  const goals = data.goals.filter(g => g.current).map(({ platform, weeks }) => {
    assertWeeks(weeks);
    return { platform, weeks };
  });
  const actuals = goals.map(({ platform }) => {
    const accounts = connections.filter(c => c.platform === platform);
    const actual = platformActual(data, platform, stage.startsOn, addDays(stage.endExclusive, -1));
    if (accounts.some(c => !c.consentRead || c.status !== 'connected')) {
      actual.complete = false;
      if (!data.posts.some(p => p.platform === platform && p.reach !== null)) actual.value = null;
    }
    return actual;
  });
  const progress = goalProgress(goals, actuals);
  if (!progress.total) return <p>本阶段没有有效目标。</p>;
  return <div className={h.totals}>
    <p>达标 {progress.met} / {progress.total} 个平台 · 一个平台超出的部分，不能补另一个平台的差额</p>
    {progress.metrics.map(m => {
      const partial = progress.platforms.some(p => p.metric === m.metric && !actuals.find(a => a.platform === p.platform)?.complete);
      const percent = m.ratio === null ? null : Math.min(m.ratio < 1 ? 99.9 : 100, Math.round(m.ratio * 1000) / 10);
      return <div key={m.metric}>
        <strong>{partial && m.value !== null && '≥ '}{number(m.value)}</strong> / {fmt(m.target)} 次{unit(m.metric)}
        {percent === null ? ' · 数据未读全，进度待核' :
          <> · 进度 {percent}% · {m.missing ? '还差 ' + fmt(m.missing) + ' 次' : '已达标'}
            <span className={s.track} role="progressbar" aria-label={unit(m.metric) + '进度'}
              aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
              <i style={{ width: percent + '%' }} />
            </span></>}
      </div>;
    })}
    {progress.platforms.map(p => {
      const values = data.posts.flatMap(post => post.platform === p.platform && post.reach !== null ? [post.reach] : []).sort((a,b) => a-b);
      const mid = Math.floor(values.length / 2);
      const median = values.length >= 5 ? (values[mid] + values[Math.floor((values.length - 1) / 2)]) / 2 : null;
      const complete = actuals.find(a => a.platform === p.platform)?.complete;
      return <p key={p.platform}><b>{PLATFORMS[p.platform].name}</b> · {!complete && p.value !== null && '≥ '}
        {number(p.value)} / {fmt(p.target)} 次{unit(p.metric)} · {p.state === 'met' ? '达标' : p.missing === null ? '待核' : '还差 ' + fmt(p.missing)}
        <small>{!complete || median === null ? '数据或样本不足，暂不判断常态' : '单帖中位数 ' + fmt(median) + ' 次（含全部已读帖）'}</small>
      </p>;
    })}
  </div>;
}

export function HistoryStats({ data, stages }: { data: HistoryDetail; stages: StageHeader[] }) {
  const { stage, posts, publications, connections, tries } = data;
  const time = (value: string) => stamp(value, stage.timeZone);
  const stageName = (id: string | null) => {
    const row = stages.find(s => s.id === id);
    return row ? '第 ' + row.number + ' 阶段' : id ? '其他阶段' : '无对应阶段';
  };
  const slots = data.slots.filter(slot => slot.state !== 'removed');
  const missing = posts.filter(p => !p.hasSnapshot).length;
  const unread = posts.filter(p => p.hasSnapshot && p.reach === null).length;
  return <>
    <Stats data={data} />
    <div className={h.coverage}>
      {connections.map(c => <p key={c.id}>{PLATFORMS[c.platform].name} · {c.status !== 'connected' ? '连接已断开' :
        !c.consentRead ? '读取授权已关闭' : !c.readThrough ? '读取未完' : '数据读到 ' + c.readThrough}
        {c.lastSuccessAt && ' · 上次读取 ' + time(c.lastSuccessAt)}</p>)}
      {data.goals.filter(g => g.current && !connections.some(c => c.platform === g.platform))
        .map(g => <p key={g.id}>{PLATFORMS[g.platform].name} · 暂无可用连接</p>)}
      {data.undated.map(u => <p key={u.platform}>{PLATFORMS[u.platform].name} 有 {u.posts} 条发布时间未知，未归入本段</p>)}
      {data.waiting.map(w => <p key={w.platform + w.on}>{PLATFORMS[w.platform].name} · {w.on ?? '日期未知'} · {w.publications} 条发布待查</p>)}
      {!!(missing + unread) && <p>缺快照 {missing} 条 · 缺播放或展示数 {unread} 条</p>}
    </div>
    <details><summary>逐帖数据 · {posts.length} 条</summary>
      {posts.map((p,i) => <p key={p.id}>{i + 1}. {PLATFORMS[p.platform].name} · {time(p.postedAt)}
        {' · '}{number(p.reach)} 次{unit(p.metric)}{!p.hasSnapshot && ' · 缺快照'}
        <small>赞 {number(p.likes)} · 评论 {number(p.comments)} · 分享 {number(p.shares)}</small>
        <small>观测时间 · {[[p.metric,unit(p.metric)],['likes','赞'],['comments','评论'],['shares','分享']]
          .map(([key,label]) => label + ' ' + (p.observedAt[key] ? time(p.observedAt[key]) : '未知')).join(' · ')}</small>
      </p>)}
    </details>
    <details><summary>四周计划 · {slots.length} 项 · 修订 {stage.planRevision}</summary>
      <p>缺少当时的每日任务记录，完成情况未知。</p>
      {slots.map(slot => <p key={slot.id}>{slot.plannedOn} · {slot.platforms.map(p => PLATFORMS[p].name).join('、')}
        {' · '}{slot.title || slot.direction || '方向待定'} · {slot.state === 'skipped' ? '已跳过' : slot.workItemId ? '已关联作品' : '未关联作品'}</p>)}
    </details>
    <details><summary>发布记录 · {publications.length} 条（含模拟）</summary>
      {publications.map(p => <p key={p.id}>{PLATFORMS[p.platform].name} · {p.simulated ? '模拟，不计实绩' :
        p.state === 'published' ? '已发布' : p.state === 'unknown' ? '结果待查' : '未确认发布'}
        {p.publishedAt && ' · ' + time(p.publishedAt)}
        <small>计划 · {stageName(p.plannedStageId)}　实际 · {stageName(p.actualStageId)}</small>
      </p>)}
    </details>
    <details><summary>试验与当时的依据 · {tries.length} 条</summary>
      <p>同一做法至少需要三次有效试验，另需五条可比作品。模拟不作结论。</p>
      {tries.map(t => <p key={t.id}>{PLATFORMS[t.platform].name} · {time(t.decidedAt)} · {t.sourceDeleted ? '来源已删除' : t.change}
        <small>{t.simulatedSource || t.simulatedResult ? '模拟记录' : t.state === 'withdrawn' ? '已撤回' :
          t.state === 'rejected' ? '未采纳' : !t.carriedOut || !t.outcome ? '暂无有效结果' :
          ({ better: '好转', same: '持平', worse: '下降', insufficient: '数据不足' })[t.outcome]}</small>
        <small>{t.basis ? '确认时依据 · ' + (t.basis.asOf ? time(t.basis.asOf) : '时间未知') +
          ' · 可比作品 ' + number(t.basis.comparedPosts) + ' 条 · ' +
          (t.basis.facts?.map(f => f.name + ' ' + number(f.value)).join('、') || '未记录数值') : '当时的依据不可用'}</small>
      </p>)}
    </details>
  </>;
}
