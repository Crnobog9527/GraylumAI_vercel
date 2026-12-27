/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import { useRef, useState, type ReactNode } from 'react';
import { trpc } from '@/trpc/client';
import type { DraftData } from './confirmation';
import { isLocalSimulationHost, simulationPreview } from './simulation';
import { workspaceHref } from '../workspace-url';
import s from './position.module.css';
import { localNodes, PositionCanvas } from './canvas';

type Props = {
  actor: string; businessId: string; draft: DraftData; refresh: () => Promise<DraftData | null>;
  coach?: ReactNode; form?: ReactNode; editing?: boolean;
  onBusy?: (busy: boolean) => void;
};

export function SimulationPanel({ actor, businessId, draft, refresh, onBusy, form, coach, editing }: Props) {
  const access = trpc.firstLoop.access.useQuery(undefined, { refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false, gcTime: 0 });
  const write = trpc.workbench.execute.useMutation({ retry: false });
  const [review, show] = useState<ReturnType<typeof simulationPreview>>(null);
  const [message, notify] = useState('');
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const request = useRef<{ signature: string; requestId: string } | null>(null);
  const allowed = (data: typeof access.data) => isLocalSimulationHost() && data?.actor === actor
    && 'localSimulation' in data && data.localSimulation === true;
  if (!access.isFetchedAfterMount || access.isError || !allowed(access.data)) {
    return form ? <PositionCanvas current={1} nodes={[form]} coach={coach} /> : <p>无法核对当前账号的模拟权限。</p>;
  }
  if (draft.snapshot.state === 'published') return <PositionCanvas current={5} simulation nodes={[null, null, null, null, <div key="saved">
    <h3>定位已定稿</h3>
    <p>本机模拟 · 接下来请选择已有的平台账号或新建一个账号。</p>
    <button type="button" className={s.primary} onClick={() => window.location.replace(workspaceHref({ businessId, tab: 'goals', platform: 'all' }))}>
      归到账号</button>
  </div>]} />;
  const preview = simulationPreview(draft);
  const close = () => show(null);
  const finalize = async () => {
    if (!review || lock.current) return;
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
      if (!saved || saved.snapshot.state !== 'published') throw new Error('UNCONFIRMED');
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
    {!editing && <button type="button" className={s.primary} disabled={!preview}
      onClick={() => { notify(''); show(preview); }}>预览定位</button>}
    {message && <p role="alert">{message}</p>}
  </>} />;
  const nodes = localNodes(review.facts, false);
  return <PositionCanvas key="review" current={2} nodes={nodes} simulation actions={<>
    <p className={s.note}>本机模拟，仅将三步已确认资料汇编定稿。定稿后还需要你明确选择或新建平台账号。</p>
    <div className={s.actions}>
      <button type="button" className={s.modify} disabled={busy} onClick={() => { close(); notify(''); }}>取消</button>
      <button type="button" className={s.primary} disabled={busy} onClick={finalize}>{busy ? '正在核对…' : '确认定稿'}</button>
    </div>
    {message && <p role="alert">{message}</p>}
  </>} />;
}
