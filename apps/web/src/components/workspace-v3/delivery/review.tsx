/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useRef, useState } from 'react';
import { addDays, coachFacts, PLATFORM_METRIC, platformActual, type GrowthPublication, type GrowthSummary } from '@repo/api/src/shared/growth';
import { trpc } from '@/trpc/client';
import type { LoopPageProps } from '../loop-page';
import { PLATFORMS } from '../platforms';
import type { PlatformId } from '../workspace-types';
import { change, decision, nextSlots, priorDecision, reviewSources, slotName, type Slot } from './plan';
import { Receipt } from './publish';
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
  const accounts = view.brand.platforms;
  const scope = view.platform === 'all' && accounts.length === 1 ? accounts[0]!.platform : view.platform;
  const sources = reviewSources(facts, scope);
  const [selected, select] = useState<string | null>(null);
  const active = selected ? sources.find(row => row.pub.id === selected)
    : slotId ? sources.find(row => row.source.id === slotId) : sources[0];
  const { goal } = coachFacts(facts, scope);
  const goals = goal?.platforms.filter(g => scope === 'all' || scope === g.platform) ?? [];
  const prior = active && priorDecision(facts, active.pub);
  const steps = [
    ['定目标', goals.length ? '已确认' : '未设置'],
    ['做事', sources.length ? '已模拟' : '等发布'],
    ['看数据', goals.some(g => (g.value ?? 0) > 0) ? '有实绩' : '等数据'],
    ['找差距', goals.length && goals.every(g => g.missing !== null) ? '已核对' : '待核对'],
    ['改下一轮', prior?.state === 'accepted' ? '已采纳' : prior?.state === 'rejected' ? '不采纳' : '等你定'],
  ];
  return <section className={s.panel}>
    <ol className={s.steps}>
      {steps.map(([name, label]) => <li key={name}><small>{name}</small><b>{label}</b></li>)}
    </ol>
    <div>
      <small>{scope === 'all' ? '全平台' : PLATFORMS[scope].name} · 阶段复盘</small>
      <h2>{props.readOnly ? '查看历史复盘'
        : active ? '模拟发布完成，下一条只换开头试试' : '先发出一条，再看下一条改哪里'}</h2>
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
        {!active && <>
            <p>{slotId || selected ? '找不到这条作品的模拟回执，请重新选择。' : '当前计划还没有成功的模拟发布。'}</p>
            <button type="button" onClick={() => open('schedule')}>去发布排期</button>
          </>}
      </div>
    </div>
    {active && <div className={s.comparison}>
      <div className={s.stack}>
        <h3>从这条看出来的</h3>
        <strong>模拟来源 · {PLATFORMS[active.pub.platform].name} · {slotName(active.source)}</strong>
        <Receipt businessId={facts.businessId} publicationId={active.pub.id} />
        <p>这条只做了模拟发布。还没有真实数据，无法判断开头的效果。</p>
      </div>
      <div className={s.stack}>
        <h3>用到下一条</h3>
        <Suggestion key={[active.pub.id, prior?.id, prior?.revision, prior?.state].join(':')} pub={active.pub} prior={prior} {...props} />
      </div>
    </div>}
  </section>;
}

function Suggestion({ pub, facts, open, prior, readOnly }: LoopPageProps & {
  pub: GrowthPublication; prior: ReturnType<typeof priorDecision>;
}) {
  const candidates = nextSlots(facts, pub);
  const [slotId, select] = useState(candidates[0]?.id);
  const target = candidates.find(slot => slot.id === slotId) ?? candidates[0];
  const [preview, setPreview] = useState<string | null>(null);
  const [status, setStatus] = useState<'ready' | 'saving' | 'uncertain'>('ready');
  const pending = useRef(false);
  const command = useRef<ReturnType<typeof decision> | null>(null);
  const save = trpc.growth.decideReview.useMutation({ retry: false });
  const utils = trpc.useUtils();
  const metric = prior?.state === 'accepted' ? prior.metric : PLATFORM_METRIC[pub.platform];
  const basis = <dl className={s.evidence}>
    <dt>怎么做</dt><dd>{prior?.state === 'accepted' ? prior.change : change}</dd>
    <dt>依据</dt><dd>练习建议，没有真实数据，也没有观看成片。</dd>
    <dt>看哪个数</dt><dd>观察{metric === 'views' ? '播放量' : metric === 'impressions' ? '展示次数' : metric}</dd>
  </dl>;
  if (prior?.state === 'accepted') {
    const destination = facts.slots.find(row => row.id === prior.targetSlotId && row.platforms.includes(pub.platform)
      && (!prior.targetWorkItemId || row.workItemId === prior.targetWorkItemId) && (row.state === 'open' || row.state === 'taken'));
    return <div className={s.suggestion}>
      <h3>已采纳 · 待验证</h3>
      {basis}
      {destination ? <>
        <p>已带到 {destination.plannedOn} 的「{slotName(destination)}」。</p>
        <button type="button" className={s.main} onClick={() => open('topics', destination.id, pub.platform)}>
          {readOnly ? '查看下一条' : '打开下一条'}
        </button>
      </> : <p>这条安排已更改，请回到计划查看。</p>}
      {!readOnly && <Withdraw businessId={facts.businessId} attempt={prior} />}
    </div>;
  }
  if (prior?.state === 'rejected') return <p>没有采纳，原计划保持不变。</p>;
  if (prior?.state === 'settled') return <p>这次尝试已结束。</p>;
  if (readOnly) return <p>{prior?.state === 'withdrawn' && '已撤回。'}订阅后可以为下一条采纳建议。</p>;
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
    {basis}
    {prior?.state === 'withdrawn' && <p role="status">已撤回，下一条不再关联这条建议。已存稿件保留。</p>}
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

function Withdraw({ businessId, attempt }: { businessId: string; attempt: GrowthSummary['tries'][number] }) {
  const settle = trpc.growth.settleTry.useMutation({ retry: false });
  const utils = trpc.useUtils();
  const pending = useRef(false);
  const request = useRef<string | null>(null);
  const [phase, setPhase] = useState<'ready' | 'confirm' | 'saving' | 'uncertain'>('ready');
  const submit = async () => {
    if (pending.current) return;
    pending.current = true;
    setPhase('saving');
    try {
      request.current ??= crypto.randomUUID();
      await settle.mutateAsync({
        businessId, requestId: request.current, tryId: attempt.id, expectedRevision: attempt.revision,
        result: { kind: 'withdrawn' },
      });
    } catch {
      // If the reply was lost, the refreshed summary may still show a successful withdrawal.
    } finally {
      await utils.growth.summary.invalidate({ businessId }).catch(() => {});
      setPhase('uncertain');
      pending.current = false;
    }
  };
  if (phase === 'ready') return <button type="button" onClick={() => setPhase('confirm')}>撤回采纳</button>;
  if (phase === 'saving') return <p role="status">正在核对撤回结果…</p>;
  if (phase === 'uncertain') return <>
    <p role="alert">尚未确认撤回成功。</p>
    <button type="button" onClick={submit}>重试同一次撤回</button>
  </>;
  return <>
    <p>撤回后，下一条不再关联这个建议。保留选题、日期和已经保存的稿件。</p>
    <div className={s.row}>
      <button type="button" onClick={() => setPhase('ready')}>取消</button>
      <button type="button" onClick={submit}>确认撤回</button>
    </div>
  </>;
}
