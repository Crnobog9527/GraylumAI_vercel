/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { trpc } from '@/trpc/client';
import { Draft } from './draft';
import { PositionCanvas } from './canvas';
import { editKey, usePositionEdits } from './edits';
import s from './position.module.css';

const fresh = { refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false } as const;

function Create({ businessId, actor, created }: { businessId?: string; actor: string; created: (id: string, existing: boolean) => Promise<void> }) {
  const access = trpc.firstLoop.access.useQuery(undefined, { ...fresh, gcTime: 0, enabled: !businessId });
  const catalog = trpc.opc.catalog.useQuery(undefined, fresh);
  const start = trpc.opc.start.useMutation({ retry: false });
  const [problem, problemText] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const simulation = !businessId && access.data?.actor === actor && access.data.localSimulation === true;
  const registration = simulation ? access.data?.simulationRegistration : catalog.data?.[0]?.id;
  const begin = async (existing: boolean) => {
    if (!actor || !registration || lock.current) return;
    lock.current = true;
    setBusy(true);
    problemText('');
    try {
      // Persist the request identity before sending. Never start a mentor turn or grant automatic opening.
      const key = 'workspace-v3:position:' + actor + ':' + (businessId ?? 'new');
      const requestId = sessionStorage.getItem(key) || crypto.randomUUID();
      sessionStorage.setItem(key, requestId);
      const draft = await start.mutateAsync({ requestId, registration, mode: 'manual', businessId: businessId ?? null });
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
  if (!businessId && !access.isFetchedAfterMount) return <p>正在核对定位权限…</p>;
  if (!simulation && catalog.isError) return <button onClick={() => void catalog.refetch()}>重新读取定位入口</button>;
  if (!simulation && !catalog.isFetchedAfterMount) return <p>正在核对定位入口…</p>;
  return <PositionCanvas current={1} simulation={simulation} nodes={[<div key="create">
    <p>{simulation ? '填写并确认七项资料后，可预览模拟报告。' :
      '先填账号资料，保存为定位草稿。新报告生成暂未开放。'}不会调用模型或扣积分。</p>
    {registration && actor ? <div className={s.actions}>
      <button type="button" className={s.primary} disabled={busy} onClick={() => begin(false)}>
        {busy ? '正在建立…' : '建立定位草稿'} <ArrowRight size={14} /></button>
      <button type="button" className={s.modify} disabled={busy} onClick={() => begin(true)}>我已有定位</button>
    </div> : <p>当前没有可用的定位方式。</p>}
    {problem && <p role="alert">{problem}</p>}
  </div>]} />;
}

export function PositionStart({ businessId }: { businessId?: string }) {
  const list = trpc.opc.businesses.useQuery(undefined, fresh);
  const profile = trpc.user.getUserProfile.useQuery(undefined, fresh);
  const { edits, confirmations } = usePositionEdits();
  const [selected, select] = useState('');
  const [existingId, setExistingId] = useState('');
  const [dirty, setDirty] = useState(false);
  const actor = profile.data?.id;
  if (profile.isError || (profile.isFetchedAfterMount && !actor)) return <p role="alert">暂时无法核对账号。
    <button onClick={() => void profile.refetch()}>重试</button></p>;
  if (!profile.isFetchedAfterMount || !actor) return <p>正在核对账号…</p>;
  if (list.isError) return <p role="alert">暂时无法读取定位记录。<button onClick={() => void list.refetch()}>重试</button></p>;
  if (!list.isFetchedAfterMount) return <p role="status">正在查找定位记录…</p>;
  const businesses = list.data?.filter(b => !b.isArchived && (businessId ? b.businessId === businessId : !b.currentSourceVersionId)) ?? [];
  const choices = businesses.flatMap(brand => brand.drafts.map((draft, i) => ({
    ...draft, businessId: brand.businessId, name: brand.name + (brand.drafts.length > 1 ? ' · 定位 ' + (i + 1) : ''),
  })));
  const pending = choices.find(row => edits.has(editKey(actor, row)) || confirmations.has(editKey(actor, row)));
  const chosen = pending ?? choices.find(row => row.draftId === selected) ?? choices[0];
  const created = async (id: string, existing: boolean) => {
    if (existing) setExistingId(id);
    const next = await list.refetch();
    if (next.isError || !next.data?.some(b => !b.isArchived && b.drafts.some(d => d.draftId === id))) throw new Error('NOT_READY');
    select(id);
  };
  return <section className={s.canvas} aria-label="定位资料">
    <header>
      <h2>梳理账号定位</h2><small>回答右边的问题，左边会自动填好</small>
      {chosen && <select aria-label="选择定位记录" disabled={dirty || !!pending} value={chosen.draftId} onChange={e => select(e.target.value)}>
        {choices.map((draft, index) => <option key={draft.draftId} value={draft.draftId}>{index + 1} · {draft.name}</option>)}
      </select>}
    </header>
    {chosen ? <Draft existing={chosen.draftId === existingId} actor={actor} key={editKey(actor, chosen)} memoryKey={editKey(actor, chosen)}
      {...chosen} setDirty={setDirty} /> :
      businessId && !businesses.length ? <p>这个账号的定位记录已不可用。</p> :
        <Create actor={actor} businessId={businessId} created={created} />}
  </section>;
}
