/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useRef, useState } from 'react';
import { addDays, coachFacts, platformActual, type GrowthPublication, type GrowthSummary } from '@repo/api/src/shared/growth';
import { trpc } from '@/trpc/client';
import type { LoopPageProps } from '../loop-page';
import { PLATFORMS } from '../platforms';
import type { PlatformId } from '../workspace-types';
import { change, decision, nextSlots, reviewSources, slotName, type Slot } from './plan';
import s from './delivery.module.css';

const num = (value: number | null) => value === null ? '—' : value.toLocaleString('zh-CN');

function Weeks({ facts, platform }: { facts: GrowthSummary; platform: PlatformId }) {
  const stage = facts.stage;
  const goal = facts.goals.find(g => g.platform === platform);
  if (!stage || !goal) return null;
  const weeks = goal.weeks.map((target, i) => {
    const start = addDays(stage.startsOn, i * 7);
    const actual = platformActual(facts, platform, start, addDays(start, 6));
    return { target, value: start > facts.today ? null : actual.value, complete: actual.complete };
  });
  const top = Math.max(1, ...weeks.map(w => Math.max(w.target, w.value ?? 0)));
  return <div className={s.weeks}>
    {weeks.map(({ target, value, complete }, i) => <div key={i}>
      <span aria-hidden="true">
        <i style={{ height: (value ?? 0) / top * 100 + '%' }} />
        <u style={{ bottom: target / top * 100 + '%' }} />
      </span>
      <strong>{value !== null && !complete && '≥'}{num(value)}</strong>
      <small>第 {i + 1} 周</small>
      <small>目标 {num(target)}</small>
    </div>)}
  </div>;
}

export function Review(props: LoopPageProps) {
  const { facts, slotId, view, open } = props;
  const sources = reviewSources(facts, view.platform);
  const [selected, select] = useState(sources.find(row => row.source.id === slotId)?.pub.id);
  const active = sources.find(row => row.pub.id === selected) ?? sources[0];
  const { goal } = coachFacts(facts, view.platform);
  const goals = goal?.platforms.filter(g => view.platform === 'all' || view.platform === g.platform) ?? [];
  const adopted = active && facts.tries.find(t => t.publicationId === active.pub.id && t.state === 'accepted');
  const steps = [
    ['定目标', goals.length ? '已确认' : '未设置'],
    ['做事', sources.length ? '已模拟' : '等发布'],
    ['看数据', goals.some(g => (g.value ?? 0) > 0) ? '有实绩' : '等数据'],
    ['找差距', goals.length && goals.every(g => g.missing !== null) ? '已核对' : '待核对'],
    ['改下一轮', adopted ? '已采纳' : '等你定'],
  ];
  return <section className={s.panel}>
    <ol className={s.steps}>
      {steps.map(([name, label]) => <li key={name}><small>{name}</small><b>{label}</b></li>)}
    </ol>
    <div>
      <small>{view.platform === 'all' ? '全平台' : PLATFORMS[view.platform].name} · 阶段复盘</small>
      <h2>{active ? '模拟发布完成，下一条只换开头试试' : '先发出一条，再看下一条改哪里'}</h2>
      <p>模拟结果单独展示，不参与目标计算。各平台按自己的目标核对。</p>
    </div>
    <div className={s.columns}>
      <div className={s.stack}>
        {goals.length === 0 && <p>这个平台还没有目标。</p>}
        {goals.map(g => <div className={s.stack} key={g.platform}>
          <div className={s.row}>
            <h3>{PLATFORMS[g.platform].name} · {g.metric === 'views' ? '播放' : '展示'}目标</h3>
            <strong>{g.value !== null && facts.stage && !platformActual(facts, g.platform,
              facts.stage.startsOn, addDays(facts.stage.startsOn, 27)).complete && '≥'}{num(g.value)} / {num(g.target)}</strong>
          </div>
          <Weeks facts={facts} platform={g.platform} />
          <small>{g.missing === null ? '实绩数据不完整，暂时无法判断差距。' :
            g.missing === 0 ? '本阶段已达到目标。' : '离阶段目标还差 ' + num(g.missing) + ' 次。'}</small>
        </div>)}
      </div>
      <div className={s.stack}>
        <h3>模拟发布记录</h3>
        {sources.map(({ source, pub }) => <button key={pub.id} type="button" className={s.record}
          aria-pressed={pub.id === active?.pub.id} onClick={() => select(pub.id)}>
          {PLATFORMS[pub.platform].name} · {source.plannedOn} 计划 · {slotName(source)}
        </button>)}
        {active
          ? <Suggestion key={active.pub.id} pub={active.pub} {...props} />
          : <>
            <p>当前计划还没有成功的模拟发布。</p>
            <button type="button" onClick={() => open('schedule')}>去发布排期</button>
          </>}
      </div>
    </div>
  </section>;
}

function Suggestion({ pub, facts, open }: LoopPageProps & { pub: GrowthPublication }) {
  const candidates = nextSlots(facts, pub);
  const [slotId, select] = useState(candidates[0]?.id);
  const target = candidates.find(slot => slot.id === slotId) ?? candidates[0];
  const [preview, setPreview] = useState<string | null>(null);
  const [status, setStatus] = useState<'ready' | 'saving' | 'uncertain'>('ready');
  const pending = useRef(false);
  const command = useRef<ReturnType<typeof decision> | null>(null);
  const save = trpc.growth.decideReview.useMutation({ retry: false });
  const utils = trpc.useUtils();
  const prior = facts.tries.find(t => t.publicationId === pub.id && t.variable === 'opening'
    && (t.state === 'accepted' || t.state === 'rejected'));
  if (prior) return <div className={s.suggestion}>
    {prior.state === 'accepted' ? <>
      <h3>已采纳 · 待验证</h3>
      <p>{prior.change}</p>
      {prior.targetSlotId && facts.slots.some(row => row.id === prior.targetSlotId && (row.state === 'open' || row.state === 'taken'))
        ? <button type="button" className={s.main} onClick={() => open('topics', prior.targetSlotId)}>打开下一条</button>
        : <p>这条安排已更改，请回到计划查看。</p>}
    </> : <p>没有采纳，原计划保持不变。</p>}
  </div>;
  const respond = async (slot: Slot | null) => {
    if (pending.current) return;
    pending.current = true;
    setStatus('saving');
    try {
      command.current ??= decision(facts, pub, slot, crypto.randomUUID());
      await save.mutateAsync(command.current);
    } catch {
      // A lost response can still mean a committed decision. Re-read before replaying.
    } finally {
      await utils.growth.summary.invalidate({ businessId: facts.businessId }).catch(() => {});
      setStatus('uncertain');
      pending.current = false;
    }
  };
  const key = target && target.id + ':' + target.revision;
  return <div className={s.suggestion}>
    <h3>下一条只试一处</h3>
    <strong>{change}</strong>
    <p>这是一条练习建议。没有观看成片，也没有真实效果数据，不评输赢。</p>
    {status === 'saving' ? <p role="status">正在核对决定…</p> : status === 'uncertain' ? <>
      <p role="alert">还没确认是否保存。请核对会员和计划状态。</p>
      <button type="button" onClick={() => respond(null)}>重试同一决定</button>
    </> : target && key === preview ? <>
      <p>将带到 {target.plannedOn} 的「{slotName(target)}」，同时记为待验证的经验。选题和日期不变。</p>
      <div className={s.row}>
        <button type="button" onClick={() => setPreview(null)}>返回</button>
        <button className={s.main} type="button" onClick={() => respond(target)}>确认采纳</button>
      </div>
    </> : <>
      {target ? <label>用在哪一条
        <select value={target.id} onChange={e => select(e.target.value)}>
          {candidates.map(row => <option key={row.id} value={row.id}>{row.plannedOn} · {slotName(row)}</option>)}
        </select>
      </label> : <p>当前平台没有可用的下一条安排。</p>}
      <div className={s.row}>
        <button type="button" onClick={() => respond(null)}>不采纳</button>
        {target && <button className={s.main} type="button" onClick={() => setPreview(key)}>预览下一条</button>}
      </div>
    </>}
  </div>;
}
