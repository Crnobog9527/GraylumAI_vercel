/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import { AccountReads } from '../account-reads';
import { useContext, useRef, useState, type ReactNode } from 'react';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { trpc } from '@/trpc/client';
import type { DraftData } from './confirmation';
import { localPosition, simulationPreview, supportsSimulatedPlan } from './simulation';
import { workspaceHref } from '../workspace-url';
import s from './position.module.css';
import { localNodes, localResults, PositionCanvas } from './canvas';

type Props = {
  actor: string; businessId: string; draft: DraftData; refresh: () => Promise<DraftData | null>;
  readProblem?: ReactNode; coach?: ReactNode; form?: ReactNode; editing?: boolean;
  goToGoals?: boolean;
  editPlatform?: () => void; editFirst?: () => void;
  onBusy?: (busy: boolean) => void;
};

export function SimulationPanel({ actor, businessId, draft, refresh, goToGoals, onBusy, readProblem,
  form, coach, editing, editPlatform, editFirst }: Props) {
  const account = useContext(AccountReads);
  // Recovery can start a draft for a different account. Check that new entry independently.
  const shared = !goToGoals && account?.grant;
  const standalone = trpc.firstLoop.access.useQuery(undefined, {
    enabled: !shared, refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false, gcTime: 0 });
  const access = shared || standalone;
  const write = trpc.workbench.execute.useMutation({ retry: false });
  const [review, show] = useState<ReturnType<typeof simulationPreview>>(null);
  const [message, notify] = useState('');
  const [confirming, setConfirming] = useState(false);
  const lock = useRef(false);
  const title = useRef<HTMLHeadingElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef<{ signature: string; requestId: string } | null>(null);
  const allowed = (data: typeof access.data) => data?.actor === actor
    && 'localSimulation' in data && data.localSimulation === true;
  if (!confirming && readProblem) return readProblem;
  if (access.isError && (!confirming || access.error?.data || !allowed(access.data))) {
    return <button onClick={() => void access.refetch()}>重新核对模拟权限</button>;
  }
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
  const close = () => {
    setConfirming(false);
    notify('');
    show(null);
  };
  const finalize = async () => {
    if (!review || !confirming || lock.current || !supportsSimulatedPlan(review.facts.platform)) return;
    lock.current = true;
    title.current?.focus();
    setBusy(true);
    onBusy?.(true);
    notify('');
    try {
      const [permission, current] = await Promise.all([access.refetch(), refresh()]);
      if (permission.isError || !allowed(permission.data)) throw new Error('ACCESS_UNAVAILABLE');
      if (!current) throw new Error('READ_UNAVAILABLE');
      if (simulationPreview(current)?.signature !== review.signature) {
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
      notify('暂时没确认到结果。再点一次「确定定稿」，不会重复。');
      requestAnimationFrame(() => submit.current?.focus());
    } finally {
      setBusy(false);
      onBusy?.(false);
      lock.current = false;
    }
  };
  if (!review || editing) return <PositionCanvas current={1} nodes={[form]} coach={coach} simulation actions={!editing && <>
    {unsupported && <>
      <p role="alert">模拟只安排 YouTube，请先修改「平台」这一项。</p>
      <button type="button" className={s.modify} onClick={editPlatform}>修改平台</button>
    </>}
    <button type="button" className={s.primary} disabled={!preview || !!unsupported}
      onClick={() => { notify(''); show(preview); }}>预览定位</button>
    {message && <p role="alert">{message}</p>}
  </>} />;
  const nodes = localNodes(review.facts, false);
  return <PositionCanvas key="review" current={2} results={localResults(review.facts, false)} nodes={nodes} simulation actions={active => <>
    <p className={s.note}>本次模拟只安排 YouTube，其他平台不会建计划。仅汇编已确认资料，不调用模型，不扣积分。</p>
    <div className={s.actions}>
      <button type="button" className={s.modify} disabled={busy} onClick={close}>退出预览</button>
      {editFirst && <button type="button" className={s.modify} disabled={busy} onClick={() => { close(); editFirst(); }}>回到第一步修改</button>}
      {active === 4 && <Dialog open={confirming} onOpenChange={open => {
        if (lock.current) return;
        notify('');
        setConfirming(open);
      }}>
        <DialogTrigger className={s.primary}>确认定稿</DialogTrigger>
        <DialogContent tone="light" className="max-h-[90dvh] w-[calc(100%-32px)] max-w-md overflow-auto [&>button]:hidden">
          <DialogTitle ref={title} tabIndex={-1}>定稿这份报告？</DialogTitle>
          <DialogDescription asChild className="text-[#404040]">
            <ul className="list-disc pl-[18px] leading-relaxed">
              <li>存进资料库，之后的选题都按它来</li>
              <li>这是模拟报告，定稿后不能再改；要换方向得另做一份定位</li>
            </ul>
          </DialogDescription>
          {message && <p role="alert" className="text-sm">{message}</p>}
          <div className="flex justify-end gap-3">
            <DialogClose className={s.secondary} disabled={busy}>再看看</DialogClose>
            <button ref={submit} type="button" className={s.primary} disabled={busy} onClick={finalize}>
              {busy ? '正在核对…' : '确定定稿'}
            </button>
          </div>
        </DialogContent>
      </Dialog>}
    </div>
  </>} />;
}
