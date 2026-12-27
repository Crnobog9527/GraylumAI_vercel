/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { BookOpen, ChevronRight, FileText, Lightbulb, Sparkles, X } from 'lucide-react';
import { PlatformIcon } from '../platform-icon';
import { PLATFORM_METRIC, type GrowthPublication, type GrowthSummary } from '@repo/api/src/shared/growth';
import { trpc } from '@/trpc/client';
import type { LoopPageProps } from '../loop-page';
import { PLATFORMS } from '../platforms';
import { ReviewProgress } from './review-progress';
import r from './review-progress.module.css';
import { change, decision, nextSlots, planSlots, priorDecision, reviewSources, slotName, type Slot } from './plan';
import { Receipt } from './publish';
import { findWork } from '../writing/model';
import { displayDate } from '../display-date';
import { checkedWrite, type Outcome } from './write';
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
      const posts = live ? view.brand.works.find(w => w.id === source.workItemId)?.publications
        .filter(p => p.platform === platform && p.status === 'published') : undefined;
      return { source, platform, status, practice, live, posts };
    }));
  const [saving, setSaving] = useState(false);
  const platformPage = <section className={s.panel}>
    <ReviewProgress page={props} scope={scope} next={sources.some(row => priorDecision(facts, row.pub)?.state === 'accepted')} />
    <section className={r.works}>
      <h3>每条作品</h3>
      {!rows.length && <p>当前计划还没有作品。</p>}
      {rows.map(({ source, platform, status, practice, live, posts }) => <div className={r.item} key={source.id + platform}>
        <div><strong>{slotName(source)}</strong><small>{PLATFORMS[platform].name} · 计划 {displayDate(source.plannedOn)} · {status}</small></div>
        {live && practice && <small>另有一次模拟</small>}
        {live && <strong>{posts?.length && posts.every(post => post.reach !== null)
          ? posts.reduce((sum, post) => sum + (post.reach ?? 0), 0).toLocaleString('zh-CN') + (platform === 'x' ? ' 次展示' : ' 次播放')
          : '暂无数据'}</strong>}
        {practice || live ? <button type="button" data-review-slot={source.id}
          onClick={() => open('review', source.id, platform)}>查看单条复盘</button>
          : <button type="button" onClick={() => open('schedule', source.id, platform)}>查看排期</button>}
      </div>)}
    </section>
  </section>;
  if (!slotId) return platformPage;
  const liveRows = rows.filter(row => row.source.id === slotId && row.live);
  return <>
    {platformPage}
    <ReviewDialog page={props} saving={saving} title={selected ? slotName(selected) : '这条作品已不在当前计划里'}>
      <div className={s.row}>
        <span className={s.scope}>
          {scope !== 'all' && <PlatformIcon platform={scope} size={14} />}{scopeLabel} · 单条复盘
        </span>
        {props.retryNames && <button type="button" className={s.retry} onClick={props.retryNames}>重新读取</button>}
      </div>
      {liveRows.map(({ platform, posts }) => <section className={s.result} key={platform}>
        <small>{PLATFORMS[platform].name} · 已发布</small>
        {posts?.length ? posts.map((post, i) => <strong key={i}>
          {post.publishedOn ? displayDate(post.publishedOn) : '日期待核'} · {post.reach === null ? '暂无数据'
            : post.reach.toLocaleString('zh-CN') + (platform === 'x' ? ' 次展示' : ' 次播放')}
        </strong>) : <p>暂无单条数据。</p>}
      </section>)}
      {!selected ? <p>关闭后可在平台复盘里查看其他作品。</p> : !active && !liveRows.length && <div className={s.row}>
        <p>还没有发布成功的记录。</p>
        <button type="button" onClick={() => open('schedule', slotId)}>去发布排期</button>
      </div>}
      {active && <>
        <section className={s.result}>
          <small>模拟来源 · {PLATFORMS[active.pub.platform].name} · {slotName(active.source)}</small>
          <strong>这条只做了模拟发布</strong>
          <p>还没有真实数据，无法判断开头的效果。</p>
          <Receipt businessId={facts.businessId} publicationId={active.pub.id} />
        </section>
        <Suggestion key={[active.pub.id, prior?.id, prior?.revision, prior?.state].join(':')}
          {...props} pub={active.pub} source={active.source} prior={prior} saving={saving} setSaving={setSaving} />
      </>}
    </ReviewDialog>
  </>;
}

function ReviewDialog({ page, saving, title, children }: {
  page: LoopPageProps; saving: boolean; title: string; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const backdrop = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const label = useId();
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    heading.current?.focus();
    return () => dialog.close();
  }, []);
  const close = () => {
    if (!saving) page.closeReview?.();
  };
  return <dialog className={s.dialog + ' ' + s.review} ref={ref} aria-labelledby={label}
    onCancel={event => { event.preventDefault(); close(); }}
    onClose={event => {
      // Repeated Escape can force a native close even after cancel was prevented.
      const dialog = event.currentTarget;
      if (!dialog.isConnected || dialog.open) return;
      if (!saving) return close();
      dialog.showModal();
      heading.current?.focus();
    }}
    onPointerDown={event => { backdrop.current = event.target === event.currentTarget; }}
    onClick={event => { if (backdrop.current && event.target === event.currentTarget) close(); }}>
    <header>
      <h2 ref={heading} tabIndex={-1} id={label} title={title}>复盘 · {title}</h2>
      {page.reviewLibraryHref && !saving && <Link className={s.library} prefetch={false} href={page.reviewLibraryHref}
        replace={!window.navigation}>
        <BookOpen aria-hidden="true" size={15} />资料库
      </Link>}
      <button type="button" aria-label="关闭单条复盘" onClick={close} disabled={saving}><X size={16} /></button>
    </header>
    <div className={s.dialogBody}>{children}</div>
  </dialog>;
}

type SaveLock = { setSaving: (saving: boolean) => void };
const namedTarget = (slot: Slot) => 'nameUnavailable' in slot ? '这条作品' : '「' + slotName(slot) + '」';

function Suggestion({ pub, source, facts, open, prior, readOnly, saving, setSaving }: LoopPageProps & SaveLock & {
  pub: GrowthPublication; source: Slot; saving: boolean; prior: ReturnType<typeof priorDecision>;
}) {
  const candidates = nextSlots(facts, pub);
  const [slotId, select] = useState(candidates[0]?.id);
  const target = candidates.find(slot => slot.id === slotId);
  const [preview, setPreview] = useState<{ slot: Slot; contentVersionId: string | null; copyVersionId: string | null } | null>(null);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<'ready' | 'saving' | Outcome['state']>('ready');
  const [error, setError] = useState<string>();
  const pending = useRef(false);
  const command = useRef<ReturnType<typeof decision> | null>(null);
  const save = trpc.growth.decideReview.useMutation({ retry: false });
  const utils = trpc.useUtils();
  const metric = prior?.state === 'accepted' ? prior.metric : PLATFORM_METRIC[pub.platform];
  const destination = prior?.state === 'accepted' ? facts.slots.find(row =>
    row.id === prior.targetSlotId && row.platforms.includes(pub.platform)
    && (!prior.targetWorkItemId || row.workItemId === prior.targetWorkItemId)
    && (row.state === 'open' || row.state === 'taken')) : target;
  const advice = prior?.state === 'accepted' ? prior.change : change;
  const sourceName = slotName(source);
  const destinationName = destination ? slotName(destination) : '暂无可用安排';
  const basis = <>
    <h3><Sparkles aria-hidden="true" size={16} />下一条，我建议只试一处</h3>
    <strong>先改开头，其他部分照旧</strong>
    <div className={s.comparison}>
      <div>
        <FileText size={16} aria-hidden="true" />
        <div><small>从这条看出来的</small><b title={sourceName}>{sourceName}</b></div>
      </div>
      <ChevronRight size={16} aria-hidden="true" />
      <div>
        <Lightbulb size={16} aria-hidden="true" />
        <div><small>用到下一条</small><b title={destinationName}>{destinationName}</b></div>
      </div>
    </div>
    <dl className={s.evidence}>
      <div><dt>怎么做</dt><dd>{advice}</dd></div>
      <div><dt>依据</dt><dd>练习建议，没有真实数据，也没有观看成片。</dd></div>
      <div><dt>看哪个数</dt><dd>观察{metric === 'views' ? '播放量' : metric === 'impressions' ? '展示次数' : metric}</dd></div>
    </dl>
  </>;
  if (prior?.state === 'accepted') {
    return <div className={s.suggestion}>
      {basis}
      <strong className={s.accepted}>已采纳 · 待验证</strong>
      {destination ? <p>已带到 {displayDate(destination.plannedOn)} 的{namedTarget(destination)}。</p>
        : <p>这条安排已更改，请回到计划查看。</p>}
      <div className={s.row}>
        {destination && <button type="button" className={s.main} disabled={saving}
          onClick={() => open('topics', destination.id, pub.platform)}>
          {readOnly ? '查看下一条' : '打开下一条'}
        </button>}
        {!readOnly && <Withdraw businessId={facts.businessId} attempt={prior} setSaving={setSaving} />}
      </div>
    </div>;
  }
  if (prior?.state === 'rejected') return <p>没有采纳，原计划保持不变。</p>;
  if (prior?.state === 'settled') return <p>这次尝试已结束。</p>;
  if (readOnly) return <p>{prior?.state === 'withdrawn' && '已撤回。'}订阅后可以为下一条采纳建议。</p>;
  const showPreview = async (slot: Slot) => {
    setError(undefined);
    if (!slot.workItemId) {
      setPreview({ slot, contentVersionId: null, copyVersionId: null });
      return;
    }
    setLoading(true);
    try {
      const [library, saved] = await Promise.all([
        utils.opc.library.fetch({ search: '', from: null, to: null }, { staleTime: 0 }),
        utils.growth.workCopy.fetch({ businessId: facts.businessId, workItemId: slot.workItemId }, { staleTime: 0 }),
      ]);
      const work = findWork(library, facts.businessId, slot.workItemId);
      if (!work?.sourceAvailable) {
        setError('下一条作品已不可用，请重新选择。');
        return;
      }
      const kind = work.contentType === 'video' ? 'script' : 'brief';
      const body = work.content.filter(row => row.kind === kind).sort((a, b) => b.version - a.version)[0];
      setPreview({ slot, contentVersionId: body?.id ?? null, copyVersionId: saved.copy?.id ?? null });
    } catch {
      setError('暂时无法核对下一条的稿件版本，请重新预览。');
    } finally {
      setLoading(false);
    }
  };
  const respond = async (slot: Slot | null) => {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setStatus('saving');
    setError(undefined);
    const result = await checkedWrite(() => {
      command.current ??= decision(facts, pub, slot, crypto.randomUUID(), preview ?? undefined);
      return save.mutateAsync(command.current);
    }, () => utils.growth.summary.invalidate({ businessId: facts.businessId }), slot || command.current?.target ? 'adopt' : false);
    pending.current = false;
    setSaving(false);
    if (result.state === 'refused') {
      command.current = null;
      setPreview(null);
      setError(result.message);
      setStatus('ready');
    } else setStatus(result.state);
  };
  const changed = preview && (target?.id !== preview.slot.id || target.revision !== preview.slot.revision
    || target.workItemId !== preview.slot.workItemId || target.plannedOn !== preview.slot.plannedOn);
  return <div className={s.suggestion}>
    {basis}
    {prior?.state === 'withdrawn' && <p role="status">已撤回，下一条不再关联这条建议。已存稿件保留。</p>}
    {error && <p role="alert" className={s.warning}>未保存。{error}</p>}
    {changed && status === 'ready' && <p role="alert" className={s.warning}>下一条的安排有变化，请重新预览。</p>}
    {status === 'confirmed' ? <p role="status">决定已保存，刷新后查看。</p> : status === 'saving' ? <p role="status">正在核对决定…</p> : status === 'uncertain' ? <>
      <p role="alert">未收到明确回复，还没确认是否保存。</p>
      <button type="button" onClick={() => respond(null)}>重试同一决定</button>
    </> : loading ? <p role="status">核对下一条的稿件版本…</p> : target && preview && !changed ? <>
      <p>将带到 {displayDate(target.plannedOn)} 的{namedTarget(target)}，同时记为待验证的经验。选题和日期不变。</p>
      <div className={s.row}>
        <button className={s.main} type="button" onClick={() => respond(preview.slot)}>确认采纳</button>
        <button className={s.secondary} type="button" onClick={() => setPreview(null)}>返回</button>
      </div>
    </> : <>
      {candidates.length ? <label>用在哪一条
        <select value={target?.id ?? ''} onChange={e => { setPreview(null); setError(undefined); select(e.target.value); }}>
          {!target && <option disabled value="">请重新选择下一条</option>}
          {candidates.map(row => <option key={row.id} value={row.id}>{displayDate(row.plannedOn)} · {slotName(row)}</option>)}
        </select>
      </label> : <p>当前平台没有可用的下一条安排。</p>}
      <div className={s.row}>
        {target && <button className={s.main} type="button" onClick={() => void showPreview(target)}>预览下一条</button>}
        <button className={s.secondary} type="button" onClick={() => respond(null)}>不采纳</button>
      </div>
    </>}
  </div>;
}

function Withdraw({ businessId, attempt, setSaving }: SaveLock & { businessId: string; attempt: GrowthSummary['tries'][number] }) {
  const settle = trpc.growth.settleTry.useMutation({ retry: false });
  const utils = trpc.useUtils();
  const pending = useRef(false);
  const request = useRef<string | null>(null);
  const [phase, setPhase] = useState<'ready' | 'confirm' | 'saving' | Outcome['state']>('ready');
  const [error, setError] = useState<string>();
  const submit = async () => {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setPhase('saving');
    request.current ??= crypto.randomUUID();
    const requestId = request.current;
    const result = await checkedWrite(() => settle.mutateAsync({
      businessId, requestId, tryId: attempt.id, expectedRevision: attempt.revision, result: { kind: 'withdrawn' },
    }), () => utils.growth.summary.invalidate({ businessId }));
    pending.current = false;
    setSaving(false);
    if (result.state === 'refused') setError(result.message);
    setPhase(result.state);
  };
  if (phase === 'confirmed') return <p role="status">已撤回，刷新后查看。</p>;
  if (phase === 'refused') return <p role="alert" className={s.warning}>撤回未执行。{error}</p>;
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
