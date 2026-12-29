/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useDelayedRefresh, useGoalReads } from '../account-reads';
import { WorkLibrary } from '../directory-reads';
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ConfirmedPlan } from '@/app/(zh-hans)/app/positioning/[draftId]/published-goals';
import { trpc } from '@/trpc/client';
import { supportsSimulatedPlan, type localPosition } from '../position-start/simulation';
import s from './goals.module.css';
import { accountDisplayName } from '../platforms';
import { localNodes, localResults, PositionCanvas } from '../position-start/canvas';

export type LocalPosition = NonNullable<ReturnType<typeof localPosition>>;

// Plan limits count UTF-16 units. Do not send a split emoji to the database.
const topicPrefix = (topic: string, limit: number) => topic.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '');

export function LocalPlan({ draftId, version, position, busy, canPlan, hasGoal, reconfirm }: {
  draftId: string; version: string; position: LocalPosition; busy: boolean; canPlan: boolean; hasGoal: boolean; reconfirm: ReactNode;
}) {
  const { grant } = useGoalReads();
  const library = useContext(WorkLibrary)!;
  const libraryDelayed = useDelayedRefresh(library);
  const attach = trpc.opc.attachDraftAccount.useMutation({ retry: false });
  const utils = trpc.useUtils();
  const [issue, setIssue] = useState('');
  const lock = useRef(false);
  const brands: { businessId: string; name: string; sourceVersionId: string | null;
    accounts: { account: string; platform: string }[] }[] = library.data?.businesses ?? [];
  const brand = brands.find(b => b.sourceVersionId === version);
  // The business list can advance to a new report before the library is refreshed.
  const [checked, setChecked] = useState('');
  const missing = !brand && library.isFetchedAfterMount && !library.isError && checked !== version;
  useEffect(() => {
    if (!missing || library.isFetching) return;
    setChecked(version);
    void library.refetch();
  }, [library, missing, version]);
  if (grant.isError || (library.isError && !libraryDelayed))
    return <button onClick={() => { void grant.refetch(); void library.refetch(); }}>重新核对账号</button>;
  if (!grant.isFetchedAfterMount || !library.isFetchedAfterMount || missing || (!brand && library.isFetching)) return <p>正在查找定稿的账号…</p>;
  if (!grant.data?.localSimulation || !grant.data.actor) return null;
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
  const source = { platform: 'youtube' as const, positioningVersionId: version, directions: [topicPrefix(position.topic, 80)],
    firstTitle: topicPrefix(position.topic, 120) };
  const planOnly = hasGoal && canPlan && !reconfirm && accounts.length === 1 && supportsSimulatedPlan(position.platform);
  return <PositionCanvas current={5} planPending={planOnly} complete={!canPlan && !reconfirm} results={localResults(position, true)} simulation
    nodes={[...localNodes(position, true), <section key="account">
      {!planOnly && <>
      <small>模拟定位 · 已定稿</small>
      <h3>{position.topic}</h3>
      <p>目标 · {position.goal}</p><p>给谁看 · {position.audience}</p><p>主平台 · {position.platform}</p>
      <details><summary>核对定稿资料</summary>
        <p>对标 · {position.reference}</p><p>投入与限制 · {position.limits}</p><p>已有条件 · {position.resources}</p>
      </details>
    <h3>选择平台账号</h3>
      <p>本次模拟只安排 YouTube，其他平台不会建计划。</p>
      </>}
      {!supportsSimulatedPlan(position.platform) ? <p>当前模拟仅支持 YouTube。</p> :
        accounts.length > 1 ? <p>找到多个 YouTube 账号，无法确定归属。</p> :
          !accounts.length ? <>
            <p>在当前品牌下新建一个练习账号，不会连接外部平台。</p>
            <button type="button" className={s.primary} disabled={busy || attach.isPending} onClick={create}>新建 YouTube 账号</button>
            {issue && <p role="alert">{issue}</p>}
          </> : <>
            {!planOnly && <p>YouTube · {accountDisplayName(accounts[0].account, brand.name)}</p>}
            {reconfirm ?? (canPlan && <ConfirmedPlan draftId={draftId} source={source}
              busy={busy} canvas={hasGoal ? 'plan' : 'goal'} />)}
          </>}
    </section>]} />;
}
