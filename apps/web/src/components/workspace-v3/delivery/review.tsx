/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useEffect, useLayoutEffect, useId, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { BookOpen, ChevronRight, FileText, Lightbulb, Sparkles, X } from 'lucide-react';
import { PlatformSwitch } from '../platform-switch';
import { PlatformIcon } from '../platform-icon';
import { type GrowthPublication, type GrowthSummary } from '@repo/api/src/shared/growth';
import { trpc } from '@/trpc/client';
import type { LoopPageProps } from '../loop-page';
import { PLATFORMS } from '../platforms';
import { type ReviewResult, evidence, PublicationMetrics, PublicationResult, reachLabel } from './publication-result';
import { ReviewProgress } from './review-progress';
import r from './review-progress.module.css';
import { coverNote, metricName, parts, suggestionsByPart, watch, type Part } from './plan';
import { labels, Evidence, AdviceOptions } from './advice';
import { adviceDecision, decision, latestLive, liveReviewEnabled, nextSlots, planSlots, priorDecision, reviewSources, slotName, type Slot } from './plan';
import { useReviewResults } from '../directory-reads';
import { Receipt } from './publish';
import { findWork } from '../writing/model';
import { displayDate } from '../display-date';
import { checkedWrite, type Outcome } from './write';
import s from './delivery.module.css';

type Step = 'card' | 'pick' | 'preview';
export function Review(props: LoopPageProps) {
  return liveReviewEnabled(props.facts) ? <ReviewQuery {...props} /> : <ReviewPage {...props} />;
}

function ReviewQuery(props: LoopPageProps) {
  const { facts, slotId, view } = props;
  const utils = trpc.useUtils();
  const sources = reviewSources(facts, view.platform, true, props.publicationId)
    .filter(x => !x.pub.simulated && (props.publicationId === undefined || x.source.id === slotId));
  const ids = sources.map(x => x.pub.id);
  // DeliveryCanvas keys this view by brand, platform and slot. Unrelated publications must not
  // replace an open dialog's query and unmount its pending decision or retry command.
  const [initialIds] = useState(ids);
  const selected = sources.filter(x => x.source.id === slotId);
  const publicationIds = selected.length && selected.every(x => initialIds.includes(x.pub.id)) ? initialIds : ids;
  const { query, warm } = useReviewResults(facts.businessId, publicationIds, !!slotId);
  const { data, isError, isFetchedAfterMount, refetch } = query;
  const retry = () => Promise.allSettled([utils.growth.summary.invalidate({ businessId: facts.businessId }), refetch()]);
  return <ReviewPage {...props} results={(warm || isFetchedAfterMount) && !isError ? data ?? [] : []}
    readAt={query.dataUpdatedAt} retryResults={retry} pending={!warm && !isFetchedAfterMount && !isError} />;
}

function ReviewPage(props: LoopPageProps & {
  readAt?: number; results?: readonly ReviewResult[]; pending?: boolean; retryResults?: () => Promise<unknown> }) {
  const { facts, slotId, view, open, results } = props;
  const resultFor = (pub: GrowthPublication) => results?.find(row =>
    row.id === pub.id && row.platform === pub.platform && row.revision === pub.revision);
  const accounts = view.brand.platforms;
  const scope = view.platform === 'all' && accounts.length === 1 ? accounts[0]!.platform : view.platform;
  const sources = reviewSources(facts, scope, !!results, props.publicationId);
  const scopeLabel = scope === 'all' ? '全平台' : PLATFORMS[scope].name;
  const slots = planSlots(facts, scope);
  const works = slots.filter(row => row.workItemId);
  const selected = works.find(row => row.id === slotId);
  const matches = sources.filter(row => row.source.id === slotId);
  const active = matches.length === 1 ? matches[0] : undefined;
  const latest = active && resultFor(active.pub);
  const current = active && priorDecision(facts, active.pub);
  const rows = works.flatMap(source => source.platforms.filter(p => scope === 'all' || p === scope)
    .map(platform => {
      const records = facts.publications.filter(pub => pub.workItemId === source.workItemId && pub.platform === platform);
      const live = latestLive(records);
      const practice = records.find(pub => pub.simulated && pub.state === 'published');
      const scheduled = records.some(pub => pub.state === 'pending' && pub.simulated && pub.simulationScheduled);
      const status = live ? '已发布' : scheduled ? '模拟已排' : practice ? '已模拟' : records.some(pub => pub.state === 'failed') ? '上次没成功'
        : records.some(pub => pub.state === 'pending' || pub.state === 'unknown') ? '结果待核' : '未发布';
      const posts = live && !results ? view.brand.works.find(w => w.id === source.workItemId)?.publications
        .filter(p => p.platform === platform && p.status === 'published') : undefined;
      return { source, platform, status, practice, scheduled, live, posts, current: live && resultFor(live) };
    }));
  const publication = [facts.businessId, slotId, active?.pub.id, active?.pub.revision].join(':');
  const [locked, lock] = useState<{
    publication: string; result?: ReviewResult; prior: typeof current; readAt?: number; phase: 'saving' | Outcome['state'];
  }>();
  // Plan and evidence refresh independently. Keep the same dialog until both have settled.
  const changedDecision = locked?.prior?.id !== current?.id || locked?.prior?.revision !== current?.revision ||
    locked?.prior?.state !== current?.state;
  // An immediate network error can reach the query observer after the mutation has settled.
  const awaitingRead = locked?.result && locked.readAt === props.readAt;
  const retain = locked?.publication === publication && (locked.phase === 'saving' ||
    (locked.phase === 'uncertain' ? !changedDecision : awaitingRead && (!changedDecision || locked.phase === 'confirmed')));
  if (locked && !retain) lock(undefined);
  const saving = !!retain && (locked.phase === 'saving' || locked.phase === 'uncertain');
  const prior = retain ? locked.prior : current;
  const result = retain ? locked.result : latest;
  const key = [publication, prior?.id, prior?.revision, prior?.state].join(':');
  const setSaving: SaveLock['setSaving'] = phase => lock(previous =>
    phase === 'saving' || previous?.publication === publication ? { publication, prior, result, phase, readAt: props.readAt } : previous);
  const [screen, show] = useState({ key, step: 'card' as Step });
  if (screen.key !== key) show({ key, step: 'card' });
  const pickingEmpty = screen.step === 'pick' && active && !nextSlots(facts, active.pub).length;
  if (screen.key === key && pickingEmpty) show({ key, step: 'card' });
  const step = screen.key === key && !pickingEmpty ? screen.step : 'card';
  const platformPage = <section className={s.panel}>
    <ReviewProgress page={props} scope={scope} next={sources.some(row => priorDecision(facts, row.pub)?.state === 'accepted')} />
    <section className={r.works}>
      <h3>每条作品</h3>
      {!rows.length && <p>当前计划还没有作品。</p>}
      {rows.map(({ source, platform, status, practice, scheduled, live, posts, current }) => <div className={r.item} key={source.id + platform}>
        <div><strong>{slotName(source)}</strong><small>{PLATFORMS[platform].name} · 计划 {displayDate(source.plannedOn)} · {status}</small></div>
        {live && scheduled && <small>另有模拟排期</small>}
        {live && practice && <small>另有一次模拟</small>}
        {live && results && <strong>{current ? reachLabel(current) : props.pending ? '读取中…' : '暂时无法读取'}</strong>}
        {live && !results && <strong>{posts?.length && posts.every(post => post.reach !== null)
          ? posts.reduce((sum, post) => sum + (post.reach ?? 0), 0).toLocaleString('zh-CN') + (platform === 'x' ? ' 次展示' : ' 次播放')
          : '暂无数据'}</strong>}
        {practice || live ? <button type="button" data-review-slot={source.id}
          onClick={() => open('review', source.id, platform)}>查看单条复盘</button>
          : <button type="button" onClick={() => open('schedule', source.id, platform)}>查看排期</button>}
      </div>)}
    </section>
  </section>;
  if (props.publicationId !== undefined && !active) return <>
    {platformPage}
    <ReviewDialog step="card" page={props} saving={false} title={selected ? slotName(selected) : '发布记录'}>
      <p role="alert">这条发布记录不可用。请检查平台筛选，或返回今日任务刷新清单。</p>
    </ReviewDialog>
  </>;
  if (!slotId) return platformPage;
  const liveRows = rows.filter(row => row.source.id === slotId && row.live);
  return <>
    {platformPage}
    <ReviewDialog step={step} page={props} saving={saving} title={selected ? slotName(selected) : '这条作品已不在当前计划里'}>
      {step === 'card' && <>
      <div className={s.row}>
        <span className={s.scope}>
          {scope !== 'all' && <PlatformIcon platform={scope} size={14} />}{scopeLabel} · 单条复盘
        </span>
        {props.retryNames && <button type="button" className={s.retry} onClick={props.retryNames}>重新读取</button>}
      </div>
      {matches.length > 1 && <div className={s.row}>{matches.map(({ pub }) =>
        <button key={pub.id} type="button" onClick={() => open('review', slotId, pub.platform)}>
          查看 {PLATFORMS[pub.platform].name} 复盘
        </button>)}</div>}
      {active && !active.pub.simulated && (result
        ? <PublicationResult row={result} pub={active.pub} title={slotName(active.source)} zone={facts.stage?.timeZone} asOf={facts.asOf} />
        : props.pending ? <p role="status">正在读取这条作品…</p>
        : <p role="alert">{props.publicationId === undefined ? '暂时无法核对这次发布。' : '这条发布记录不可用。'}
          <button type="button" onClick={props.retryResults}>重新读取数据</button></p>)}
      {props.publicationId === undefined && !results && liveRows.map(({ platform, posts }) => <section className={s.result} key={platform}>
        <small>{PLATFORMS[platform].name} · 已发布</small>
        {posts?.length ? posts.map((post, i) => <strong key={i}>
          {post.publishedOn ? displayDate(post.publishedOn) : '日期待核'} · {post.reach === null ? '暂无数据'
            : post.reach.toLocaleString('zh-CN') + (platform === 'x' ? ' 次展示' : ' 次播放')}
        </strong>) : <p>暂无单条数据。</p>}
      </section>)}
      {!selected ? <p>关闭后可在平台复盘里查看其他作品。</p> : !matches.length && !liveRows.length && <div className={s.row}>
        <p>还没有发布成功的记录。</p>
        <button type="button" onClick={() => open('schedule', slotId)}>去发布排期</button>
      </div>}
      {active?.pub.simulated && <>
        <section className={s.result}>
          <small>模拟 · {PLATFORMS[active.pub.platform].name} · {slotName(active.source)}</small>
          <Receipt businessId={facts.businessId} publicationId={active.pub.id} />
        </section>
      </>}
      </>}
      {active && (active.pub.simulated || result) && <Suggestion result={result} refresh={props.retryResults} key={key}
        step={step} go={next => show({ key, step: next })}
        {...props} pub={active.pub} source={active.source} prior={prior} saving={saving} setSaving={setSaving} />}
      {result && step === 'card' && <PublicationMetrics row={result} />}
    </ReviewDialog>
  </>;
}

function ReviewDialog({ step, page, saving, title, children }: {
  step: Step; page: LoopPageProps; saving: boolean; title: string; children: ReactNode;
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
  useLayoutEffect(() => {
    heading.current?.focus();
    const body = ref.current?.querySelector('.' + s.dialogBody);
    if (body) body.scrollTop = 0;
  }, [step]);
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
      <h2 ref={heading} tabIndex={-1} id={label} title={step === 'card' ? title : undefined}>
        {step === 'pick' ? '下一条只试哪一处' : step === 'preview' ? '确认下一条怎么试' : '复盘 · ' + title}
      </h2>
      {step === 'card' && page.reviewLibraryHref && !saving && <Link className={s.library} prefetch={false} href={page.reviewLibraryHref}
        replace={!window.navigation}>
        <BookOpen aria-hidden="true" size={15} />资料库
      </Link>}
      <button type="button" aria-label="关闭单条复盘" onClick={close} disabled={saving}><X size={16} /></button>
    </header>
    <div className={s.dialogBody}>
      {page.publicationId && page.onScope && step === 'card' && !saving && <PlatformSwitch
        platforms={page.view.brand.platforms.map(p => p.platform)} scope={page.view.platform} onScope={page.onScope} />}
      {children}
    </div>
  </dialog>;
}

type SaveLock = { setSaving: (phase: 'saving' | Outcome['state']) => void };
const namedTarget = (slot: Slot) => 'nameUnavailable' in slot ? '这条作品' : '「' + slotName(slot) + '」';

function Suggestion({ publicationId, step, go, result, refresh, pub, source, facts, open, prior, readOnly, saving, setSaving }: LoopPageProps & SaveLock & {
  step: Step; go: (step: Step) => void;
  refresh?: () => Promise<unknown>; result?: ReviewResult; pub: GrowthPublication; source: Slot; saving: boolean; prior: ReturnType<typeof priorDecision>;
}) {
  const [part, setPart] = useState<Part>(result?.suggestion ?? 'opening');
  const [draft, pick] = useState<Part>(result?.suggestion ?? 'opening');
  const [reconsider, setReconsider] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const adopt = useRef<HTMLButtonElement>(null);
  const read = useRef(0);
  // The plan removes an adopted slot before the evidence query necessarily succeeds.
  const [submittedSlots, rememberSlots] = useState<ReturnType<typeof nextSlots>>();
  const slots = submittedSlots ?? nextSlots(facts, pub);
  const [selected, setSelected] = useState<string>();
  const [choice, chooseKey] = useState<string>();
  const options = !pub.simulated && prior?.state !== 'accepted' && (!slots.length || slots.some(slot => !slot.workItemId))
    ? result?.advice : undefined;
  const item = options?.find(x => x.key === selected) ?? options?.[0];
  const compatible = parts(pub.platform).find(key => key === item?.variable
    && suggestionsByPart[key][1] === item.change && watch(pub.platform, key) === item.metric);
  const candidates = item?.variable === 'direction' ? slots.filter(s => !s.workItemId && s.id === result?.directionSlot)
    : options ? [...slots.filter(s => !s.workItemId), ...slots.filter(s => compatible && s.workItemId)] : slots;
  const [seen, setSeen] = useState(result?.digest);
  if (!candidates.length && reconsider && step === 'card' && !saving) setReconsider(false);
  const [slotId, select] = useState(candidates[0]?.id);
  const target = candidates.find(slot => slot.id === slotId);
  const [preview, setPreview] = useState<{ slot: Slot; contentVersionId: string | null; copyVersionId: string | null } | null>(null);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<'ready' | 'saving' | Outcome['state']>('ready');
  const [error, setError] = useState<string>();
  const pending = useRef(false);
  const command = useRef<ReturnType<typeof decision | typeof adviceDecision> | null>(null);
  const save = trpc.growth.decideReview.useMutation({ retry: false });
  const utils = trpc.useUtils();
  const active = prior?.state === 'accepted' ? (result?.saved?.tryId === prior.id ? result.saved.item : undefined) : item;
  const variable = prior?.state === 'accepted' ? prior.variable : active?.variable ?? part;
  const label = Object.hasOwn(labels, variable) ? labels[variable as keyof typeof labels] : null;
  const metric = prior?.state === 'accepted' ? prior.metric : active?.metric ?? watch(pub.platform, part);
  const destination = prior?.state === 'accepted' ? facts.slots.find(row =>
    row.id === prior.targetSlotId && row.platforms.includes(pub.platform)
    && (!prior.targetWorkItemId || row.workItemId === prior.targetWorkItemId)
    && (row.state === 'open' || row.state === 'taken')) : step === 'preview' ? target : candidates[0];
  const advice = prior?.state === 'accepted' ? prior.change : active?.change ?? suggestionsByPart[part][1];
  const sourceName = slotName(source);
  const destinationName = destination ? slotName(destination) : '暂无可用安排';
  const basis = active?.variable === null ? <p>{active.reason}</p> : <>
    <h3><Sparkles aria-hidden="true" size={16} />下一条，我建议只试一处</h3>
    <strong>{variable === 'direction' ? (advice.startsWith('按计划换一个例子') ? '按计划换一个例子' : '按计划换方向')
      : result && label ? '可以试试改' + label : label ? '先改' + label : '下一条只改一处'}，其他部分照旧</strong>
    <div className={s.comparison}>
      <div>
        <FileText size={16} aria-hidden="true" />
        <div><small>{result ? '这条作品' : '从这条看出来的'}</small><b title={sourceName}>{sourceName}</b></div>
      </div>
      <ChevronRight size={16} aria-hidden="true" />
      <div>
        <Lightbulb size={16} aria-hidden="true" />
        <div><small>用到下一条</small><b title={destinationName}>{destinationName}</b></div>
      </div>
    </div>
    <dl className={s.evidence}>
      <div><dt>怎么做</dt><dd>{advice}{variable === 'cover' && <><br />{coverNote}</>}</dd></div>
      <div><dt>依据</dt><dd>{active ? <Evidence item={active} /> : result ? evidence(result) : '一次只改一处，方便下次比较。'}</dd></div>
      <div><dt>看哪个数</dt><dd>观察{metricName(metric)}</dd></div>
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
        {!readOnly && <Withdraw refresh={refresh} businessId={facts.businessId} attempt={prior} setSaving={setSaving} />}
      </div>
    </div>;
  }
  const rejected = prior?.state === 'rejected';
  const choose = () => {
    chooseKey(item?.variable ? item.key : options?.find(x => x.variable)?.key);
    pick(part);
    go('pick');
    setError(undefined);
  };
  const back = () => {
    read.current++;
    setLoading(false);
    setPreview(null);
    setError(undefined);
    go('card');
    requestAnimationFrame(() => (step === 'pick' ? trigger : adopt).current?.focus());
  };
  if (rejected && !reconsider && step === 'card') return <div className={s.suggestion}>
    <p>先不试，原计划保持不变。</p>
    {!readOnly && !!candidates.length && <div className={s.row}><button type="button" ref={trigger} onClick={choose}>重新选一处</button></div>}
    {!candidates.length && <p>当前平台没有可用的下一条安排。</p>}
  </div>;
  if (prior?.state === 'settled') return <p>这次尝试已结束。</p>;
  if (readOnly) return <p>{prior?.state === 'withdrawn' && '已撤回。'}订阅后可以为下一条采纳建议。</p>;
  const showPreview = async (slot: Slot) => {
    const token = ++read.current;
    select(slot.id);
    setSeen(result?.digest);
    setPreview(null);
    setError(undefined);
    setLoading(false);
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
      if (token !== read.current) return;
      const work = findWork(library, facts.businessId, slot.workItemId);
      if (!work?.sourceAvailable) {
        setError('下一条作品已不可用，请重新选择。');
        return;
      }
      const kind = work.contentType === 'video' ? 'script' : 'brief';
      const body = work.content.filter(row => row.kind === kind).sort((a, b) => b.version - a.version)[0];
      setPreview({ slot, contentVersionId: body?.id ?? null, copyVersionId: saved.copy?.id ?? null });
    } catch {
      if (token === read.current) setError('暂时无法核对下一条的稿件版本，请重新预览。');
    } finally {
      if (token === read.current) setLoading(false);
    }
  };
  const respond = async (slot: Slot | null) => {
    if (pending.current) return;
    pending.current = true;
    setSaving('saving');
    if (!command.current) rememberSlots(slots);
    setStatus('saving');
    setError(undefined);
    let conflict = false;
    const outcome = await checkedWrite(() => {
      command.current ??= active?.variable && result?.digest && !slot?.workItemId
        ? adviceDecision(facts, pub, slot, active.key, result.digest)
        : decision(facts, pub, slot, crypto.randomUUID(), preview ?? undefined, compatible ?? part, publicationId);
      return save.mutateAsync(command.current).catch(e => {
        conflict = !!active && e instanceof Error && e.message === 'GROWTH_VERSION_CONFLICT';
        throw e;
      });
    }, active && refresh ? refresh : () => utils.growth.summary.invalidate({ businessId: facts.businessId }),
      slot || command.current?.target ? 'adopt' : false);
    pending.current = false;
    setSaving(outcome.state);
    if (outcome.state === 'refused') {
      rememberSlots(undefined);
      command.current = null;
      setPreview(null);
      if (active) {
        go('card');
        setSelected(undefined);
      }
      setError(conflict ? '数据或安排已变化，请重新查看建议再采纳。' : outcome.message);
      setStatus('ready');
    } else setStatus(outcome.state);
  };
  const changed = preview && (seen !== result?.digest || target?.id !== preview.slot.id || target.revision !== preview.slot.revision
    || target.workItemId !== preview.slot.workItemId || target.plannedOn !== preview.slot.plannedOn);
  if (step === 'pick' && candidates.length) return <div className={s.stack}>
    <p className={s.origin}>来自《{sourceName}》 · 只试一处，方便下次比较</p>
    {options ? <AdviceOptions items={options} draft={choice} pick={chooseKey} /> : parts(pub.platform).map(key => <label className={s.choice} key={key}>
      <input type="radio" name="part" checked={draft === key} onChange={() => pick(key)} />
      <span><small>{suggestionsByPart[key][0]}{key === (result?.suggestion ?? 'opening') && ' · 建议'}</small>
        <strong>{suggestionsByPart[key][1]}</strong>
        <small>看哪个数：{metricName(watch(pub.platform, key))}</small>
      </span>
    </label>)}
    <div className={s.row}>
      <button type="button" className={s.main} onClick={() => {
        setSelected(choice);
        setPart(draft);
        setReconsider(true);
        go('card');
      }}>就试这一处</button>
      <button type="button" className={s.secondary} onClick={() => { setReconsider(false); back(); }}>返回</button>
    </div>
  </div>;
  const locked = status !== 'ready';
  const next = target ?? candidates[0];
  return <div className={s.suggestion}>
    {step === 'preview' && status !== 'confirmed' && <label>用在哪一条
      <select value={target?.id ?? ''} disabled={locked} onChange={e => {
        const row = candidates.find(item => item.id === e.target.value);
        if (row) void showPreview(row);
      }}>
        {!target && <option disabled value="">请重新选择下一条</option>}
        {candidates.map(row => <option key={row.id} value={row.id}>{displayDate(row.plannedOn)} · {slotName(row)}</option>)}
      </select>
    </label>}
    {basis}
    {!locked && prior?.state === 'withdrawn' && <p role="status">已撤回，下一条不再关联这条建议。已存稿件保留。</p>}
    {error && <p role="alert" className={s.warning}>未保存。{error}</p>}
    {changed && !locked && <p role="alert" className={s.warning}>{active ? '数据或安排' : '下一条的安排'}有变化，请重新预览。</p>}
    {!next && <p>当前平台没有可用的下一条安排。</p>}
    {status === 'confirmed' ? <p role="status">决定已保存，刷新后查看。</p> : status === 'saving' ? <p role="status">正在核对决定…</p> : status === 'uncertain' ? <>
      <p role="alert">未收到明确回复，还没确认是否保存。</p>
      <div className={s.row}><button type="button" onClick={() => respond(null)}>重试同一决定</button></div>
    </> : step === 'preview' ? <>
      {loading && <p role="status">核对下一条的稿件版本…</p>}
      {target && preview && !changed && <p>将带到 {displayDate(target.plannedOn)} 的{namedTarget(target)}
        {active?.variable === 'direction' ? '。' : '，同时记为待验证的经验。'}选题和日期不变。</p>}
      <div className={s.row}>
        {target && (error || changed) ? <button type="button" onClick={() => void showPreview(target)}>重新预览</button>
          : <button className={s.main} type="button" disabled={!target || !preview || loading}
            onClick={() => preview && respond(preview.slot)}>确认采纳</button>}
        <button className={s.secondary} type="button" onClick={back}>返回</button>
      </div>
    </> : <div className={s.row}>
      {next && active?.variable !== null && <>
        <button className={s.main} type="button" ref={adopt} onClick={() => {
          go('preview');
          void showPreview(candidates[0]!);
        }}>下一条就试它</button>
      </>}
      {next && (!options || options.some(x => x.variable && x.key !== active?.key)) &&
        <button type="button" ref={trigger} onClick={choose}>换一处试</button>}
      {active?.variable !== null && <button className={s.secondary} type="button" onClick={() => {
        if (rejected) {
          setReconsider(false);
          requestAnimationFrame(() => trigger.current?.focus());
        }
        else void respond(null);
      }}>先不试</button>}
    </div>}
  </div>;
}

function Withdraw({ businessId, attempt, setSaving, refresh }: SaveLock & {
  refresh?: () => Promise<unknown>; businessId: string; attempt: GrowthSummary['tries'][number] }) {
  const settle = trpc.growth.settleTry.useMutation({ retry: false });
  const utils = trpc.useUtils();
  const pending = useRef(false);
  const request = useRef<string | null>(null);
  const [phase, setPhase] = useState<'ready' | 'confirm' | 'saving' | Outcome['state']>('ready');
  const [error, setError] = useState<string>();
  const submit = async () => {
    if (pending.current) return;
    pending.current = true;
    setSaving('saving');
    setPhase('saving');
    request.current ??= crypto.randomUUID();
    const requestId = request.current;
    const result = await checkedWrite(() => settle.mutateAsync({
      businessId, requestId, tryId: attempt.id, expectedRevision: attempt.revision, result: { kind: 'withdrawn' },
    }), refresh ?? (() => utils.growth.summary.invalidate({ businessId })));
    pending.current = false;
    setSaving(result.state);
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
