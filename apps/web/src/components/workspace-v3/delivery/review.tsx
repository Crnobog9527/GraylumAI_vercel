/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useRef, useState } from 'react';
import { PLATFORM_METRIC, type GrowthPublication, type GrowthSummary } from '@repo/api/src/shared/growth';
import { trpc } from '@/trpc/client';
import type { LoopPageProps } from '../loop-page';
import { PLATFORMS } from '../platforms';
import { ReviewProgress } from './review-progress';
import r from './review-progress.module.css';
import { change, decision, nextSlots, planSlots, priorDecision, reviewSources, slotName, type Slot } from './plan';
import { Receipt } from './publish';
import s from './delivery.module.css';

export function Review(props: LoopPageProps) {
  const { facts, slotId, view, open } = props;
  const accounts = view.brand.platforms;
  const scope = view.platform === 'all' && accounts.length === 1 ? accounts[0]!.platform : view.platform;
  const sources = reviewSources(facts, scope);
  const scopeLabel = scope === 'all' ? '全平台' : PLATFORMS[scope].name;
  const slots = planSlots(facts, scope);
  const works = slots.filter(row => row.workItemId);
  const selected = works.find(row => row.id === slotId);
  const active = sources.find(row => row.source.id === slotId);
  const prior = active && priorDecision(facts, active.pub);
  const rows = works.flatMap(source => source.platforms.filter(p => scope === 'all' || p === scope)
    .map(platform => {
      const records = facts.publications.filter(pub => pub.workItemId === source.workItemId && pub.platform === platform);
      const live = records.find(pub => !pub.simulated && pub.state === 'published');
      const practice = records.find(pub => pub.simulated && pub.state === 'published');
      const status = live ? '已发布' : practice ? '已模拟' : records.some(pub => pub.state === 'failed') ? '上次没成功'
        : records.some(pub => pub.state === 'pending' || pub.state === 'unknown') ? '结果待核' : '未发布';
      return { source, platform, status, practice, live };
    }));
  if (!slotId) return <section className={s.panel}>
    <ReviewProgress page={props} scope={scope} next={sources.some(row => priorDecision(facts, row.pub)?.state === 'accepted')} />
    <section className={r.works}>
      <h3>每条作品</h3>
      {!rows.length && <p>当前计划还没有作品。</p>}
      {rows.map(({ source, platform, status, practice, live }) => <div className={r.item} key={source.id + platform}>
        <div><strong>{slotName(source)}</strong><small>{PLATFORMS[platform].name} · 计划 {source.plannedOn} · {status}</small></div>
        {live && practice && <small>另有一次模拟</small>}
        {practice || live ? <button type="button" onClick={() => open('review', source.id, platform)}>查看单条复盘</button>
          : <button type="button" onClick={() => open('schedule', source.id, platform)}>查看排期</button>}
      </div>)}
    </section>
  </section>;
  return <section className={s.panel}>
    <div className={s.row}>
      <button type="button" onClick={() => open('review')}>返回平台复盘</button>
      <small>{scopeLabel} · 阶段复盘</small>
    </div>
    <h2>{selected ? slotName(selected) : '这条作品已不在当前计划里'}</h2>
    {rows.filter(row => row.source.id === slotId && row.live).map(({ platform, source }) => {
      const actual = view.brand.works.find(w => w.id === source.workItemId)?.publications
        .filter(p => p.platform === platform && p.status === 'published');
      return <section key={platform}>
        <h3>{PLATFORMS[platform].name} · 已发布</h3>
        {actual?.length ? actual.map((post,i) => <p key={i}>{post.publishedOn} · {post.reach === null ? '暂无数据'
          : post.reach.toLocaleString('zh-CN') + (platform === 'x' ? ' 次展示' : ' 次播放')}</p>) : <p>暂无单条数据。</p>}
      </section>;
    })}
    {selected && !active && !rows.some(row => row.source.id === slotId && row.live) &&
      <button type="button" onClick={() => open('schedule', slotId)}>去发布排期</button>}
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
