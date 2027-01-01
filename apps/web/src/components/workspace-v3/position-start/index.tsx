/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { trpc } from '@/trpc/client';
import { useVerifiedRead } from '../directory-reads';
import { GoalHandoff, handoffBinding, pendingHandoff } from '../coach/report';
import { MentorStart, MentorDraft } from '../coach';
import { useDelayedRefresh, useGoalReads } from '../account-reads';
import { workspaceHistory } from '../workspace-history';
import { useGoalTarget } from './goal-target';
import { Draft } from './draft';
import { PositionCanvas } from './canvas';
import { editKey, usePositionEdits } from './edits';
import s from './position.module.css';

const fresh = { refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false } as const;

type StartProps = { businessId?: string; recovery?: never } | { recovery: { canSwitch: boolean; origin: string }; businessId?: never };

function Create({ businessId, actor, created, recovery }: StartProps & { actor: string; created: (id: string, existing: boolean) => Promise<void> }) {
  // A recovery can create a different account. Only that path needs its own fresh grant.
  const { grant } = useGoalReads();
  const { abandon } = useGoalTarget();
  const recoveryAccess = trpc.firstLoop.access.useQuery(undefined, { ...fresh, gcTime: 0, enabled: !!recovery });
  const access = recovery ? recoveryAccess : grant;
  const warm = useVerifiedRead('catalog') && !!businessId;
  const catalog = trpc.opc.catalog.useQuery(undefined, { ...fresh, refetchOnMount: !warm && 'always' });
  const start = trpc.opc.start.useMutation({ retry: false });
  const [problem, problemText] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const simulation = !businessId && access.data?.actor === actor && access.data.localSimulation === true;
  const registration = simulation ? access.data?.simulationRegistration : catalog.data?.[0]?.id;
  const begin = async (existing: boolean) => {
    if (!actor || !registration || lock.current) return;
    abandon();
    lock.current = true;
    setBusy(true);
    problemText('');
    try {
      // Persist the request identity before sending. Never start a mentor turn or grant automatic opening.
      const key = 'workspace-v3:position:' + actor + ':' + (recovery ? 'recover:' + recovery.origin : businessId ?? 'new');
      const requestId = sessionStorage.getItem(key) || crypto.randomUUID();
      sessionStorage.setItem(key, requestId);
      const draft = await start.mutateAsync({ requestId, registration, mode: 'manual',
        ...(!recovery && { businessId: businessId ?? null }) });
      await created(draft.draftId, existing);
      sessionStorage.removeItem(key);
    } catch (cause) {
      problemText(cause instanceof Error && cause.message === 'OPC_PROFILE_LIMIT'
        ? '定位档案数量已达上限，请先整理已有档案。'
        : '没有确认草稿是否建好。重试会核对同一次请求。');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  if (!businessId && access.isError) return <button onClick={() => void access.refetch()}>重新核对定位权限</button>;
  if (!businessId && (!access.isFetchedAfterMount || access.isPending)) return <p className={s.checking}>正在核对定位权限…</p>;
  if (!simulation && catalog.isError) return <button onClick={() => void catalog.refetch()}>重新读取定位入口</button>;
  if (!simulation && !warm && !catalog.isFetchedAfterMount) return <p>正在核对定位入口…</p>;
  if (recovery) return <section className={s.recovery} aria-labelledby="position-unavailable">
    <h3 id="position-unavailable">这份定位已不可用，可能已被收回。</h3>
    <p>原来的作品和计划还在原账号里，没有改动。</p>
    <div className={s.actions}>
      {recovery.canSwitch && <button type="button" className={s.modify} aria-haspopup="dialog"
        disabled={busy} onClick={() => workspaceHistory.openSheet('brands')}>切换账号</button>}
      {registration && <button type="button" className={s.primary} disabled={busy} aria-describedby="position-new-account"
        onClick={() => begin(false)}>{busy ? '正在建立…' : '重新做一份定位'} <ArrowRight size={14} /></button>}
    </div>
    <p id="position-new-account">{registration ? '会另建一个账号，原来的作品和计划不会搬过去。' : '当前没有可用的定位方式。'}</p>
    {problem && <p role="alert">{problem}</p>}
  </section>;
  return <PositionCanvas current={1} simulation={simulation} nodes={[<div key="create">
    <p>{simulation ? '填写并确认七项资料后，可预览定位报告。' :
      '先填账号资料，保存为定位草稿。新报告生成暂未开放。'}不会调用模型或扣积分。</p>
    {registration && actor ? <div className={s.actions}>
      <button type="button" className={s.primary} disabled={busy} onClick={() => begin(false)}>
        {busy ? '正在建立…' : '建立定位草稿'} <ArrowRight size={14} /></button>
      <button type="button" className={s.modify} disabled={busy} onClick={() => begin(true)}>我已有定位</button>
    </div> : <p>当前没有可用的定位方式。</p>}
    {problem && <p role="alert">{problem}</p>}
  </div>]} />;
}

export function PositionStart(props: StartProps) {
  return <Start {...props} reads={useGoalReads()} />;
}

// Only ask for the isolated pilot locally. The server checks membership, registration and binding again.
function Pilot({ actor, target, created, children }: {
  actor: string; target?: { draftId: string; businessId: string }; created: (id: string, existing: boolean) => Promise<void>;
  children: React.ReactNode;
}) {
  const confirmation = trpc.opc.confirmStep.useMutation({ retry: false });
  const access = trpc.firstLoop.coachAccess.useQuery(target, { ...fresh, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false });
  const delayed = useDelayedRefresh(access);
  if (access.isError && !delayed)
    return <button type="button" onClick={() => void access.refetch()}>重新核对访谈权限</button>;
  if (!access.isFetchedAfterMount || access.isPending) return <p>正在核对定位入口…</p>;
  const gate = access.data;
  if (!gate) return children;
  if (gate.actor !== actor) return <p>当前账号已变化，请刷新。</p>;
  if (!target && !gate.bound) return <MentorStart actor={actor} created={({ draftId }) => created(draftId, false)} />;
  if (!gate.bound || gate.bound.draftId !== target?.draftId || gate.bound.businessId !== target.businessId)
    return <p>这份访谈已不可用。</p>;
  const { businessId, draftId, projectId, sessionId, roundId } = gate.bound;
  return <MentorDraft minimum={gate.minimum} stepIds={gate.stepIds} initial={gate.stepId} confirm={confirmation.mutateAsync}
    identity={{ actor, businessId, draftId, projectId, sessionId, roundId }} />;
}

function Start({ reads, ...props }: StartProps & { reads: Pick<ReturnType<typeof useGoalReads>, 'brands' | 'profile'> }) {
  const { businessId, recovery } = props;
  const { brands: list, profile } = reads;
  const { abandon } = useGoalTarget();
  const { edits, confirmations, selections, selectDraft } = usePositionEdits();
  const [existingId, setExistingId] = useState('');
  const [dirty, setDirty] = useState(false);
  const actor = profile.data?.id;
  const key = actor && recovery ? 'workspace-v3:resume:' + actor + ':' + recovery.origin : '';
  const [resume, setResume] = useState<{ key: string; id: string }>();
  useEffect(() => {
    if (!key || !list.isFetchedAfterMount || list.isError || !list.data) return;
    // Only remember an identifier. Revalidate ownership and draft status against the fresh list.
    const id = localStorage.getItem(key);
    const valid = id && list.data.some(b => !b.isArchived && !b.currentSourceVersionId && b.drafts.some(d => d.draftId === id));
    if (id && !valid) localStorage.removeItem(key);
    const savedId = valid ? id : '';
    setResume(prev => prev?.key === key && prev.id === savedId ? prev : { key, id: savedId });
  }, [key, list.data, list.isError, list.isFetchedAfterMount]);
  const delayProfile = useDelayedRefresh(profile);
  const delayList = useDelayedRefresh(list);
  if ((profile.isError && !delayProfile) || (profile.isFetchedAfterMount && !actor)) return <p role="alert">暂时无法核对账号。
    <button onClick={() => void profile.refetch()}>重试</button></p>;
  if (!profile.isFetchedAfterMount || !actor) return <p>正在核对账号…</p>;
  if (list.isError && !delayList) return <p role="alert">暂时无法读取定位记录。
    <button onClick={() => void list.refetch()}>重试</button></p>;
  if (!list.isFetchedAfterMount || (key && resume?.key !== key)) return <p role="status">正在查找定位记录…</p>;
  if (!recovery && typeof window !== 'undefined' && window.location.hostname === '127.0.0.1') {
    const pendingReport = pendingHandoff(actor);
    if (pendingReport) for (const brand of list.data ?? []) {
      if (brand.isArchived || !brand.currentSourceVersionId || (businessId && businessId !== brand.businessId)) continue;
      for (const draft of brand.drafts) {
        const id = { ...draft, actor, businessId: brand.businessId };
        if (pendingReport === handoffBinding(id)) return <GoalHandoff id={id} />;
      }
    }
  }
  const businesses = list.data?.filter(b => !b.isArchived && (businessId ? b.businessId === businessId : !b.currentSourceVersionId)) ?? [];
  const choices = businesses.flatMap(brand => brand.drafts.map((draft, i) => ({
    ...draft, businessId: brand.businessId, name: brand.name + (brand.drafts.length > 1 ? ' · 定位 ' + (i + 1) : ''),
  })));
  const pending = choices.find(row => edits.has(editKey(actor, row)) || confirmations.has(editKey(actor, row)));
  // Recovery must never silently pick an unrelated unfinished positioning.
  const scope = JSON.stringify([actor, businessId]);
  const selected = recovery ? resume?.id : selections.get(scope);
  const selectedDraft = choices.find(row => row.draftId === selected);
  const chosen = recovery ? selectedDraft : pending ?? selectedDraft ?? choices[0];
  const created = async (id: string, existing: boolean) => {
    if (existing) setExistingId(id);
    const next = await list.refetch();
    if (next.isError || !next.data?.some(b => !b.isArchived && b.drafts.some(d => d.draftId === id))) throw new Error('NOT_READY');
    if (key) {
      localStorage.setItem(key, id);
      setResume({ key, id });
    } else selectDraft(scope, id);
  };
  if (recovery && !chosen) return <Create actor={actor} recovery={recovery} created={created} />;
  const fallback = chosen ? <Draft existing={chosen.draftId === existingId} actor={actor} key={editKey(actor, chosen)} memoryKey={editKey(actor, chosen)}
      {...chosen} setDirty={setDirty} goToGoals={!!recovery} /> :
      businessId && !businesses.length ? <p>这个账号的定位记录已不可用。</p> :
        <Create actor={actor} businessId={businessId} created={created} />;
  const content = typeof window !== 'undefined' && window.location.hostname === '127.0.0.1' && (chosen || !businessId)
    ? <Pilot key={actor + (chosen?.draftId ?? '')} actor={actor} created={created}
        target={chosen && { draftId: chosen.draftId, businessId: chosen.businessId }}>{fallback}</Pilot>
    : fallback;
  return <section className={s.canvas} aria-label="定位资料">
    <header>
      <h2>梳理账号定位</h2><small>回答右边的问题，左边会自动填好</small>
      {chosen && !recovery && <select aria-label="选择定位记录" disabled={dirty || !!pending} value={chosen.draftId}
        onChange={e => { abandon(); selectDraft(scope, e.target.value); }}>
        {choices.map((draft, index) => <option key={draft.draftId} value={draft.draftId}>{index + 1} · {draft.name}</option>)}
      </select>}
    </header>
    {content}
  </section>;
}
