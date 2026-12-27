/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import { useRef, useState, type ReactNode } from 'react';
import { trpc } from '@/trpc/client';
import type { DraftData } from './confirmation';
import { localPosition, simulationPreview, supportsSimulatedPlan } from './simulation';
import { workspaceHref } from '../workspace-url';
import s from './position.module.css';
import { localNodes, localResults, PositionCanvas } from './canvas';

type Props = {
  actor: string; businessId: string; draft: DraftData; refresh: () => Promise<DraftData | null>;
  coach?: ReactNode; form?: ReactNode; editing?: boolean;
  goToGoals?: boolean;
  editPlatform?: () => void;
  onBusy?: (busy: boolean) => void;
};

export function SimulationPanel({ actor, businessId, draft, refresh, goToGoals, onBusy, form, coach, editing, editPlatform }: Props) {
  const access = trpc.firstLoop.access.useQuery(undefined, { refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false, gcTime: 0 });
  const write = trpc.workbench.execute.useMutation({ retry: false });
  const [review, show] = useState<ReturnType<typeof simulationPreview>>(null);
  const [message, notify] = useState('');
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const request = useRef<{ signature: string; requestId: string } | null>(null);
  const allowed = (data: typeof access.data) => data?.actor === actor
    && 'localSimulation' in data && data.localSimulation === true;
  if (access.isError) return <button onClick={() => void access.refetch()}>重新核对模拟权限</button>;
  if (!access.isFetchedAfterMount) return <p>正在核对模拟权限…</p>;
  if (!allowed(access.data)) return <p>当前账号没有模拟报告权限。</p>;
  const openGoals = () => window.location.replace(workspaceHref({ businessId, tab: 'goals', platform: 'all' }));
  if (draft.snapshot.state === 'published') {
    const facts = localPosition(draft);
    if (!facts) return <p>没有核对到完整的模拟定稿资料。请刷新核对。</p>;
    return <PositionCanvas current={5} simulation results={localResults(facts, true)}
      nodes={[...localNodes(facts, true), <div key="saved">
        <h3>定位已定稿</h3>
        <p>接下来请新建平台账号。</p>
        <button type="button" className={s.primary}
          onClick={openGoals}>归到账号</button>
      </div>]} />;
  }
  const preview = simulationPreview(draft);
  const unsupported = preview && !supportsSimulatedPlan(preview.facts.platform);
  const close = () => show(null);
  const finalize = async () => {
    if (!review || lock.current || !supportsSimulatedPlan(review.facts.platform)) return;
    lock.current = true;
    setBusy(true);
    onBusy?.(true);
    notify('');
    try {
      const [permission, current] = await Promise.all([access.refetch(), refresh()]);
      if (permission.isError || !allowed(permission.data)) throw new Error('ACCESS_UNAVAILABLE');
      if (!current || simulationPreview(current)?.signature !== review.signature) {
        close();
        notify('定位资料已变化。请重新核对后再预览。');
        return;
      }
      const id = request.current?.signature === review.signature ? request.current.requestId : crypto.randomUUID();
      request.current = { signature: review.signature, requestId: id };
      await write.mutateAsync({ ...review.command, requestId: id });
      const saved = await refresh();
      if (!saved || saved.draftId !== draft.draftId || saved.snapshot.state !== 'published') throw new Error('UNCONFIRMED');
      if (goToGoals) openGoals();
      close();
    } catch {
      notify('没有核对到定稿结果。请重试，同一份内容会沿用原请求。');
    } finally {
      setBusy(false);
      onBusy?.(false);
      lock.current = false;
    }
  };
  if (!review || editing) return <PositionCanvas current={1} nodes={[form]} coach={coach} simulation actions={<>
    {!editing && unsupported && <>
      <p role="alert">模拟只安排 YouTube，请先修改「平台」这一项。请把 YouTube 写在开头。</p>
      <button type="button" className={s.modify} onClick={editPlatform}>修改平台</button>
    </>}
    {!editing && <button type="button" className={s.primary} disabled={!preview || !!unsupported}
      onClick={() => { notify(''); show(preview); }}>预览定位</button>}
    {message && <p role="alert">{message}</p>}
  </>} />;
  const nodes = localNodes(review.facts, false);
  return <PositionCanvas key="review" current={2} results={localResults(review.facts, false)} nodes={nodes} simulation actions={<>
    <p className={s.note}>本次模拟只安排 YouTube，其他平台不会建计划。仅汇编已确认资料，不调用模型，不扣积分。</p>
    <div className={s.actions}>
      <button type="button" className={s.modify} disabled={busy} onClick={() => { close(); notify(''); }}>取消</button>
      <button type="button" className={s.primary} disabled={busy} onClick={finalize}>{busy ? '正在核对…' : '确认定稿'}</button>
    </div>
    {message && <p role="alert">{message}</p>}
  </>} />;
}
