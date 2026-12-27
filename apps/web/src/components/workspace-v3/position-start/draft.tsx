/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useEffect, useRef, useState } from 'react';
import { trpc } from '@/trpc/client';
import { visibleStep, type StepInformation } from '@/components/opc/capture-state';
import { useTurnReport } from '@/app/(zh-hans)/app/positioning/[draftId]/use-turn-report';
import { ReportDiagnosis } from '@/app/(zh-hans)/app/positioning/[draftId]/report-diagnosis';
import { ReportDocumentPanel } from '@/app/(zh-hans)/app/positioning/[draftId]/report-document-panel';
import { workspaceHref } from '../workspace-url';
import s from './position.module.css';

type Props = {
  draftId: string; sessionId: string; roundId: string; businessId: string; setDirty: (dirty: boolean) => void;
};
type Step = { id: string; title: string };
type DraftData = {
  draftId: string; sessionId: string; roundId: string; accountRevision?: unknown; conversationDeleted?: boolean;
  snapshot: { state: string; workflow: { steps: Step[] }; steps: Record<string, { valid: boolean; version: number }> };
  information: Record<string, StepInformation>;
};
const fresh = { refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false } as const;

export function Draft(props: Props) {
  const { draftId, sessionId, roundId } = props;
  const read = trpc.opc.read.useQuery({ draftId }, fresh);
  if (read.isError) return <p role="alert">暂时无法读取定位草稿。<button onClick={() => void read.refetch()}>重试</button></p>;
  if (!read.isFetchedAfterMount) return <p>正在读取定位…</p>;
  const draft = read.data as DraftData | undefined;
  if (!draft || draft.draftId !== draftId || draft.sessionId !== sessionId || draft.roundId !== roundId ||
    draft.conversationDeleted || draft.accountRevision) return <p>这份记录目前不能继续填写。</p>;
  return <Current {...props} draft={draft} refresh={async () => {
    const next = await read.refetch();
    return next.isError ? null : next.data as DraftData;
  }} />;
}

type FormProps = Props & { draft: DraftData; refresh: () => Promise<DraftData | null> };

function Current(props: FormProps) {
  const { sessionId, roundId, businessId, draft, setDirty } = props;
  const { server, status, refetch } = useTurnReport(false, sessionId, roundId);
  const membership = trpc.user.getEntitlements.useQuery(undefined, fresh);
  const utils = trpc.useUtils();
  if (server.kind === 'failed') return <p role="alert">暂时无法核对报告。<button onClick={() => void refetch()}>重新读取</button></p>;
  if (server.kind === 'pending') return <p>正在核对已有报告…</p>;
  if (!status || status.state === 'cancelled') return draft.snapshot.state === 'draft'
    ? <Fields {...props} /> : <p>这份定位没有可读取的诊断。</p>;
  if (status.state !== 'completed' || !status.candidate) return <p>报告还没有完成。</p>;
  if (status.restricted) return <ReportDiagnosis value={status.diagnosis} refresh={refetch} />;
  if (membership.isError) return <button onClick={() => void membership.refetch()}>重新核对会员资格</button>;
  if (!membership.isFetchedAfterMount) return <p>正在核对会员资格…</p>;
  if (!['pro', 'gold'].includes(membership.data?.level ?? '')) return <p>订阅后可查看完整报告。</p>;
  const finish = () => {
    const href = workspaceHref({ businessId, tab: 'goals', platform: 'all' });
    void Promise.all([utils.workspaceV3.summary.invalidate(), utils.opc.businesses.invalidate(),
      utils.opc.read.invalidate({ draftId: props.draftId })]).finally(() => window.location.replace(href));
  };
  return <ReportDocumentPanel key={status.executionId} executionId={status.executionId} fallbackBody={status.body ?? ''}
    generatedComplete busy={false} onUnsaved={setDirty} onTopics={finish} onFinalized={finish} />;
}

type Edit = { stepId: string; expectedVersion: number; requestId: string; values: ReturnType<typeof visibleStep>['values'] };

function Fields({ draft, draftId, roundId, refresh, setDirty }: FormProps) {
  const write = trpc.opc.information.useMutation({ retry: false });
  const [edit, setEdit] = useState<Edit>();
  const [message, notify] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  useEffect(() => {
    if (!edit) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [edit]);
  const save = async () => {
    if (!edit || lock.current) return;
    lock.current = true;
    setBusy(true);
    notify('');
    try {
      await write.mutateAsync({ draftId, ...edit });
      const next = await refresh();
      if (!next || next.roundId !== roundId || next.snapshot.steps[edit.stepId]?.version !== edit.expectedVersion + 1) {
        notify('没有核对到刚保存的版本，请保留输入并重新核对。');
        return;
      }
      setEdit(undefined);
      setDirty(false);
      notify('这一步的资料已保存到定位草稿。');
    } catch {
      notify('没有确认保存成功。若其他窗口修改了资料，请先复制输入再刷新核对。');
    } finally {
      setBusy(false);
      lock.current = false;
    }
  };
  return <>
    <p>每次填写一步，点保存再继续。这里只保存资料，暂不生成新报告。</p>
    <div className={s.steps}>{draft.snapshot.workflow.steps.map(({ id, title }, i) => {
      const info = draft.information[id];
      const state = draft.snapshot.steps[id];
      if (!info?.schema?.length || !state) return null;
      const current = edit?.stepId === id ? edit : undefined;
      const values = current?.values ?? visibleStep(info).values;
      return <section key={id}>
        <small>第 {i + 1} 步{state.valid && ' · 已确认'}</small>
        <h3>{title}</h3>
        {info.schema.map(field => {
          const value = values[field.id];
          const protectedValue = state.valid || value?.status === 'confirmed' || value?.status === 'deferred';
          return <label key={field.id}>{field.title}
            <textarea value={value?.value ?? ''} rows={2} maxLength={400} readOnly={protectedValue}
              disabled={busy || (!!edit && !current)} onChange={e => {
                const text = e.target.value;
                if (protectedValue || lock.current) return;
                notify('');
                setDirty(true);
                setEdit({ stepId: id, expectedVersion: current?.expectedVersion ?? state.version, requestId: crypto.randomUUID(),
                  values: { ...values, [field.id]: { value: text, status: text.trim() ? 'provisional' : 'unknown', nature: 'unknown' } } });
              }} />
          </label>;
        })}
        {current && <button type="button" className={s.primary} disabled={busy} onClick={save}>
          {busy ? '保存中…' : '保存这一步'}</button>}
      </section>;
    })}</div>
    {message && <p role="status">{message}</p>}
  </>;
}
