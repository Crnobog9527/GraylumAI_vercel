/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useRef, useState } from 'react';
import { ConfirmedPlan } from '@/app/(zh-hans)/app/positioning/[draftId]/published-goals';
import { trpc } from '@/trpc/client';
import { isLocalSimulationHost, isSimPositioning } from '../position-start/simulation';
import type { DraftData } from '../position-start/confirmation';
import s from './goals.module.css';
import { localNodes, PositionCanvas } from '../position-start/canvas';

// The local document workflow publishes the user's confirmed sections. It has
// no generatedReport. Keep this separate from the paid report parser and data.
export function localPosition(value: unknown) {
  if (!isLocalSimulationHost() || !isSimPositioning(value)) return null;
  const draft = value as DraftData;
  if (draft.snapshot.state !== 'published') return null;
  const fields = draft.snapshot.workflow.steps.flatMap(step => {
    const info = draft.information[step.id];
    return info.schema.map(field => {
      const answer = info.values?.[field.id];
      return answer?.status === 'confirmed' ? answer.value.trim() : '';
    });
  });
  if (fields.length !== 7 || fields.some(field => !field)) return null;
  const [goal, topic, audience, platform, reference, limits, resources] = fields;
  return { goal, topic, audience, platform, reference, limits, resources };
}

export type LocalPosition = NonNullable<ReturnType<typeof localPosition>>;

export function LocalPlan({ draftId, version, position, busy, canPlan }: {
  draftId: string; version: string; position: LocalPosition; busy: boolean; canPlan: boolean;
}) {
  const fresh = { refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false, gcTime: 0 } as const;
  const grant = trpc.firstLoop.access.useQuery(undefined, fresh);
  const library = trpc.opc.library.useQuery({ search: '', from: null, to: null }, fresh);
  const attach = trpc.opc.attachDraftAccount.useMutation({ retry: false });
  const utils = trpc.useUtils();
  const [issue, setIssue] = useState('');
  const lock = useRef(false);
  if (grant.isError || library.isError) return <button onClick={() => { void grant.refetch(); void library.refetch(); }}>重新核对账号</button>;
  if (!grant.isFetchedAfterMount || !library.isFetchedAfterMount) return <p>正在查找定稿的账号…</p>;
  if (!grant.data?.localSimulation || !grant.data.actor) return null;
  const brands: { businessId: string; sourceVersionId: string | null; accounts: { account: string; platform: string }[] }[] = library.data?.businesses ?? [];
  const brand = brands.find(b => b.sourceVersionId === version);
  if (!brand) return <p>定稿已变化，请刷新核对。</p>;
  const accounts = brand.accounts.filter(a => a.platform === 'youtube');
  const create = async () => {
    if (!brand || lock.current || accounts.length || busy || grant.isFetching) return;
    lock.current = true;
    setIssue('');
    try {
      const saved = await attach.mutateAsync({ draftId, platform: 'youtube' });
      if (saved.businessId !== brand.businessId || saved.platform !== 'youtube') throw Error('ACCOUNT_CHANGED');
      await Promise.all([library.refetch(), utils.workspaceV3.summary.invalidate()]);
    } catch {
      setIssue('未能确认是否已建好账号，请重新核对。');
      await library.refetch();
    } finally { lock.current = false; }
  };
  const source = { platform: 'youtube' as const, positioningVersionId: version, directions: [position.topic.slice(0, 120)],
    firstTitle: position.topic.slice(0, 120) };
  return <PositionCanvas current={5} simulation nodes={[...localNodes(position, true), <section key="account"><small>本机模拟定位 · 已定稿</small>
      <h3>{position.topic}</h3>
      <p>目标 · {position.goal}</p><p>给谁看 · {position.audience}</p><p>主平台 · {position.platform}</p>
      <details><summary>核对定稿资料</summary>
        <p>对标 · {position.reference}</p><p>投入与限制 · {position.limits}</p><p>已有条件 · {position.resources}</p>
      </details>
    <h3>选择平台账号</h3>
      {!/^youtube$/i.test(position.platform) ? <p>当前本机模拟仅支持 YouTube。</p> :
        accounts.length > 1 ? <p>找到多个 YouTube 账号，无法确定归属。</p> :
          !accounts.length ? <>
            <p>在当前品牌下新建一个本机练习账号，不会连接外部平台。</p>
            <button type="button" className={s.primary} disabled={busy || attach.isPending} onClick={create}>新建 YouTube 账号</button>
            {issue && <p role="alert">{issue}</p>}
          </> : <>
            <p>YouTube · {accounts[0].account}</p>
            {canPlan && <ConfirmedPlan draftId={draftId} source={source} busy={busy} />}
          </>}
    </section>]} />;
}
