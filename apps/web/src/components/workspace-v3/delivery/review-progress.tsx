/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { addDays, assertWeeks, goalGap, platformActual } from '@repo/api/src/shared/growth';
import { GoalProgress } from '../goal-canvas/progress';
import { TaskProgress, planProgress } from '../goal-canvas/tasks';
import { phases, type LoopPageProps } from '../loop-page';
import { PLATFORMS } from '../platforms';
import type { PlatformScope } from '../workspace-types';
import { deliveryRows, liveReviewEnabled, planSlots, reviewSources, slotName } from './plan';
import s from './review-progress.module.css';

const fmt = (n: number) => n.toLocaleString('zh-CN');
const signed = (n: number) => (n > 0 ? '+' : n < 0 ? '−' : '') + fmt(Math.abs(n));
const noData = '有真实数据后，才看得出差在条数还是单条播放。';

export function reviewProgress({ facts, view }: LoopPageProps, scope: PlatformScope) {
  const { stage, today } = facts;
  if (!stage) return [];
  const end = addDays(stage.startsOn, 27);
  const goals = facts.goals.filter(g => scope === 'all' || g.platform === scope);
  return goals.map(({ platform, weeks }) => {
    assertWeeks(weeks);
    const actual = platformActual(facts, platform, stage.startsOn, end);
    const days = facts.days.filter(d => d.platform === platform && d.on >= stage.startsOn && d.on <= end);
    const posts = view.brand.works.flatMap(w => w.publications.flatMap(p =>
      p.platform === platform && p.status === 'published' && p.publishedOn && p.publishedOn >= stage.startsOn && p.publishedOn <= end
        ? [{ value: p.reach, work: w.id, on: p.publishedOn }] : []));
    // The account list covers one calendar month. Only identify individual works when that list agrees with the stage summary.
    const matched = days.every(day => {
      const rows = posts.filter(p => p.on === day.on);
      return rows.length === day.posts && rows.every(p => p.value !== null) && rows.reduce((n,p) => n + (p.value ?? 0), 0) === day.value;
    }) && days.reduce((n,d) => n + d.posts, 0) === posts.length;
    const slots = facts.slots.filter(slot => slot.state !== 'removed' && slot.platforms.includes(platform));
    const gap = goalGap({ startsOn: stage.startsOn, today, weeks, slots: slots.map(slot => slot.plannedOn), posts,
      complete: actual.complete && matched });
    const ordered = matched && actual.complete ? posts.filter(p => p.value !== null).sort((a,b) => b.value! - a.value!) : [];
    const ranked = ordered.flatMap(p => {
      const slot = slots.find(slot => slot.workItemId === p.work);
      return slot ? [{ name: slotName(slot), value: p.value! }] : [];
    });
    const unit = platform === 'x' ? '展示' : '播放';
    const label = PLATFORMS[platform].name;
    const target = weeks.reduce((n,w) => n + w, 0);
    const mean = actual.complete && matched && posts.length && actual.value !== null ? Math.round(actual.value / posts.length) : null;
    const read = days.reduce((n, d) => n + (d.value === null ? 0 : d.posts - d.unread), 0);
    return { gap, platform, ranked, label, unit, target, actual, mean, read };
  });
}

type Progress = ReturnType<typeof reviewProgress>[number];
function conclusion({ gap, label, unit }: Progress) {
  const { fromCount: count, fromResult: result } = gap;
  if (count === null || result === null) return null;
  const total = count + result;
  const reason = count < result ? '发布条数不足' : count === result ? '条数和单条表现都偏低' : '单条' + unit + '偏低';
  return label + (total >= 0 ? total ? ' 比计划多 ' + fmt(total) + ' 次' + unit : ' 跟上了计划'
    : ' 比计划少 ' + fmt(-total) + ' 次' + unit + '，主要差在' + reason);
}

function Ranking({ row }: { row: Progress }) {
  const { ranked, label, unit } = row;
  const first = ranked[0], last = ranked[ranked.length - 1];
  if (!first || !last || ranked.length < 2) return <p>{label} · 还没有两条可对照的作品。</p>;
  if (first.value === last.value) return <p>{label} · 这些作品的{unit}相同。</p>;
  return <div><small>{label} · 已匹配的计划作品</small>
    <p>拉高 · {first.name} · {fmt(first.value)} 次{unit}</p>
    <p>拖低 · {last.name} · {fmt(last.value)} 次{unit}</p>
  </div>;
}

function Breakdown({ row }: { row: Progress }) {
  const { label, unit, gap, mean } = row;
  const { fromCount, fromResult, dueValue, duePosts, published } = gap;
  if (fromCount === null || fromResult === null) return <p>{label} · 暂时无法拆解</p>;
  const scale = Math.max(1, Math.abs(fromCount), Math.abs(fromResult));
  const parts: [string, string, number][] = [
    ['条数', `计划 ${duePosts} 条，发了 ${published} 条`, fromCount],
    ['每条' + unit, '计划 ' + fmt(Math.round(dueValue / duePosts)) + (mean === null ? '，暂无数据' : '，实际 ' + fmt(mean)), fromResult],
  ];
  return <div className={s.breakdown}>
    <small>{label} · 对{unit}的影响</small>
    <small>计划算到昨天，发帖数只统计本平台在该阶段读到的真实帖子。</small>
    {parts.map(([name, text, value]) => <div key={name} className={s.delta} data-negative={value < 0}>
      <b>{name}</b><span>{text}</span><strong>{signed(value)}</strong>
      <div aria-hidden><i style={{ width: Math.abs(value) / scale * 50 + '%' }} /></div>
    </div>)}
  </div>;
}

function reason(row: Progress) {
  const { fromCount: count, fromResult: perPost } = row.gap;
  if (count === null || perPost === null) return '待核对';
  if (count + perPost >= 0) return '跟上计划';
  if (count === perPost) return '两项都偏低';
  return count < perPost ? '差在条数' : '差在每条' + row.unit;
}

function NextAction({ page, scope, practice }: { page: LoopPageProps; scope: PlatformScope; practice: boolean }) {
  const { facts, open, readOnly } = page;
  const sample = practice && reviewSources(facts, scope, liveReviewEnabled(facts)).find(row => row.pub.simulated);
  const choices = planSlots(facts, scope).flatMap(slot => deliveryRows(facts, slot, scope).map(row => ({ ...row, slot })));
  const issue = choices.find(row => row.status === '结果待核' || row.status === '上次没成功');
  const missed = choices.find(row => row.status === '计划' && row.slot.plannedOn < facts.today);
  const published = choices.find(row => row.status === '已发布');
  const upcoming = choices.find(row => row.status === '计划');
  const unnamed = sample && 'nameUnavailable' in sample.source;
  const choice = issue ?? (readOnly ? undefined : missed) ?? published ?? upcoming;
  if (sample) return <>
    <p>{unnamed ? '打开这条模拟作品' : <>打开模拟作品「{slotName(sample.source)}」</>}，查看下一条的练习建议。</p>
    <button type="button" data-review-slot={sample.source.id} data-review-practice=""
      onClick={() => open('review', sample.source.id, sample.pub.platform)}>查看练习建议</button>
  </>;
  if (!choice) return <p>先核对发布计划，等作品有了真实数据再判断。</p>;
  const { slot, platform, status } = choice;
  const name = 'nameUnavailable' in slot ? '这条作品' : '「' + slotName(slot) + '」';
  if (choice === issue) return <>
    <p>{name}{status}，先核对发布状态。</p>
    <button type="button" onClick={() => open('schedule', slot.id, platform)}>核对发布</button>
  </>;
  if (choice === published) return <>
    <p>查看{name}的{platform === 'x' ? '展示' : '播放'}数据，下一条只试一个改动。</p>
    <button type="button" data-review-slot={slot.id} data-review-actual=""
      onClick={() => open('review', slot.id, platform)}>查看这条作品</button>
  </>;
  return <>
    <p>{choice === missed ? '先检查过了计划日的' : '看看计划里的'}{name}。</p>
    <button type="button" onClick={() => open(slot.workItemId ? 'works' : 'topics', slot.id, platform)}>打开这条作品</button>
  </>;
}

export function ReviewProgress({ page, scope, next }: { page: LoopPageProps; scope: PlatformScope; next: boolean }) {
  const { facts } = page;
  const rows = reviewProgress(page, scope);
  const { published, total, simulated } = planProgress(facts, scope);
  const complete = !!rows.length && rows.every(r => r.actual.complete);
  const known = rows.some(r => r.gap.fromCount !== null);
  const conclusions = rows.map(conclusion).filter(Boolean);
  const truncated = facts.publications.length >= 200;
  const practiced = !truncated && simulated > 0 && !published && !rows.some(r => r.gap.published);
  const target = rows.length === 1 ? fmt(rows[0]!.target) + ' ' + rows[0]!.unit : rows.length ? rows.length + ' 个平台' : '未设置';
  const single = rows.length === 1 ? rows[0] : undefined;
  const read = rows.reduce((n, row) => n + row.read, 0);
  const data = single?.mean != null ? '每条 ' + fmt(single.mean) : !complete ? '等数据' : read > 0 ? '已读 ' + fmt(read) + ' 条' : '已读取';
  const gap = single ? reason(single) : known ? '分平台看' : '待核对';
  const steps: [string,string,boolean][] = [
    ['定目标', target, !!rows.length],
    ['做事', truncated ? '部分记录未读全' : practiced ? '已模拟 ' + simulated + ' 条' : published + ' / ' + total + ' 条', !truncated && total > 0 && published >= total],
    ['看数据', practiced ? '等数据' : data, complete && !practiced],
    ['找差距', practiced ? '待核对' : gap, known && !practiced],
    ['改下一轮', next ? '已采纳' : '等你定', next],
  ];
  const phase = phases[Math.min(facts.stage?.number ?? 0, phases.length - 1)]!;
  return <>
    <ol className={s.steps}>{steps.map(([name, text, done],i) =>
      <li key={name} data-state={done ? 'done' : i === 4 ? 'waiting' : 'open'}><small>{name}</small><b>{text}</b></li>)}</ol>
    <header>
      <small>{scope === 'all' ? '全平台' : PLATFORMS[scope].name} · {phase[0]} · {phase[1]}</small>
      <h2>{practiced ? '还没有真实数据，先练一次怎么改下一条' : conclusions.join('。') ||
        (total ? '按计划继续做，等数据齐了再判断' : '先安排一条作品')}</h2>
      {!!simulated && <p>已模拟 {simulated} 条，不计入发布和目标实绩。</p>}
    </header>
    <div className={s.overview}>
      {rows.length ? <GoalProgress facts={facts} scope={scope} /> : <p>这个平台还没有目标。</p>}
      <div className={s.facts}>
        <section><h3>差距拆解</h3>
          {!known || practiced ? <p>{noData}</p> : rows.map(row => <Breakdown key={row.platform} row={row} />)}
        </section>
        <section><h3>事情做到哪</h3><TaskProgress facts={facts} scope={scope} /></section>
        <section><h3>作品表现</h3>{rows.map(r => <Ranking row={r} key={r.platform} />)}
          {!rows.length && <p>有两条可对照的作品后再比较。</p>}
        </section>
      </div>
    </div>
    <div className={s.tip}>
      <strong>下一步建议</strong>
      <NextAction page={page} scope={scope} practice={practiced} />
    </div>
  </>;
}
