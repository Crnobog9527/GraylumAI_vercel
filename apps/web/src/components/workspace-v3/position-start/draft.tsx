/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useRef, useState } from 'react';
import { trpc } from '@/trpc/client';
import { stepProgress, visibleStep } from '@/components/opc/capture-state';
import { useTurnReport } from '@/app/(zh-hans)/app/positioning/[draftId]/use-turn-report';
import { ReportDiagnosis } from '@/app/(zh-hans)/app/positioning/[draftId]/report-diagnosis';
import { ReportDocumentPanel } from '@/app/(zh-hans)/app/positioning/[draftId]/report-document-panel';
import { workspaceHref } from '../workspace-url';
import { usePositionEdits } from './edits';
import { useConfirmStep, type DraftData } from './confirmation';
import { isLocalSimulationHost, isSimPositioning } from './simulation';
import { SimulationPanel } from './simulation-panel';
import s from './position.module.css';

type Props = {
  actor: string;
  memoryKey: string; draftId: string; sessionId: string; roundId: string; businessId: string; setDirty: (dirty: boolean) => void;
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
  const refresh = async () => {
    const next = await read.refetch();
    return next.isError ? null : next.data as DraftData;
  };
  const form = { ...props, draft, refresh };
  if (isLocalSimulationHost() && isSimPositioning(draft)) {
    if (draft.snapshot.state === 'published') return <SimulationPanel {...form} />;
    if (draft.snapshot.state === 'draft') return <Fields {...form} simulation />;
  }
  return <Current {...form} />;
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

function Fields({ actor, businessId, draft, draftId, sessionId, roundId, refresh, memoryKey, simulation }: FormProps & { simulation?: boolean }) {
  const write = trpc.opc.information.useMutation({ retry: false });
  const { edits, change, saved } = usePositionEdits();
  const edit = edits.get(memoryKey);
  const [message, notify] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState('');
  const { pending, confirm } = useConfirmStep(draft, memoryKey, refresh, notify);
  const { workflow, steps } = draft.snapshot;
  const count = workflow.steps.filter(step => steps[step.id]?.valid).length;
  const lock = useRef(false);
  const save = async () => {
    if (!edit || pending || lock.current) return;
    lock.current = true;
    setBusy(true);
    notify('');
    try {
      await write.mutateAsync({ draftId, ...edit });
      const next = await refresh();
      if (!next || next.draftId !== draftId || next.sessionId !== sessionId || next.roundId !== roundId || next.conversationDeleted
        || next.accountRevision || next.snapshot.steps[edit.stepId]?.version !== edit.expectedVersion + 1) {
        notify('没有核对到刚保存的版本，请保留输入并重新核对。');
        return;
      }
      saved(memoryKey, edit.requestId);
      setEditing('');
      notify('这一步的资料已保存到定位草稿。');
    } catch {
      notify('没有确认保存成功。若其他窗口修改了资料，请先复制输入再刷新核对。');
    } finally {
      setBusy(false);
      lock.current = false;
    }
  };
  return <>
    <p>已确认 {count} / {workflow.steps.length} 步。先保存，再核对并确认。{!simulation && '暂不生成新报告。'}</p>
    <div className={s.steps}>{workflow.steps.map((step, i) => {
      const { id, title } = step;
      const info = draft.information[id];
      const state = steps[id];
      if (!info?.schema?.length || !state) return null;
      const current = edit?.stepId === id ? edit : undefined;
      const values = current?.values ?? visibleStep(info).values;
      const missing = stepProgress(info, current?.values).missingRequired;
      const dependsOn = workflow.steps.find(other => step.dependsOn?.includes(other.id) && !steps[other.id]?.valid);
      const modify = editing === id || (!!current && state.valid);
      const protectedFields = state.valid || Object.values(values).some(value => value.status === 'confirmed' || value.status === 'deferred');
      const resume = pending?.stepId === id;
      const blocked = busy || !!pending || (!!edit && !current);
      return <section key={id}>
        <small>第 {i + 1} 步{state.valid && ' · 已确认'}</small>
        <h3>{title}</h3>
        {info.schema.map(field => {
          const value = values[field.id];
          const protectedValue = !modify && (state.valid || value?.status === 'confirmed' || value?.status === 'deferred');
          return <label key={field.id}>{field.title}
            <textarea value={value?.value ?? ''} rows={2} maxLength={400} readOnly={protectedValue}
              disabled={blocked} onChange={e => {
                const text = e.target.value;
                if (protectedValue || lock.current) return;
                notify('');
                change(memoryKey, { stepId: id, expectedVersion: current?.expectedVersion ?? state.version, requestId: crypto.randomUUID(),
                  values: { ...values, [field.id]: { value: text, status: text.trim() ? 'provisional' : 'unknown', nature: 'unknown' } } });
              }} />
          </label>;
        })}
        {!!missing.length && <p className={s.note}>请补充{missing.map(field => '「' + field.title + '」').join('、')}</p>}
        {!state.valid && dependsOn && <p className={s.note}>请先确认「{dependsOn.title}」</p>}
        {modify && <p className={s.note}>保存修改后，这一步和依赖它的步骤需要重新确认。</p>}
        {protectedFields && !current && !pending && <button type="button" className={s.modify} disabled={blocked}
          onClick={() => { setEditing(modify ? '' : id); notify(''); }}>{modify ? '取消修改' : '修改这一步'}</button>}
        {!current && (resume || !state.valid) && <button type="button" className={s.primary}
          disabled={busy || !!edit || (resume ? pending.running : !!pending || !!missing.length || !!dependsOn || !draft.projectId)}
          onClick={() => { setEditing(''); void confirm(step); }}>
          {resume ? pending.running ? '确认中…' : '重试确认' : '确认这一步'}
        </button>}
        {current && !busy && state.version !== current.expectedVersion &&
          <p role="alert">资料版本已变化。这里保留了你的输入，请先复制内容，再刷新核对。</p>}
        {current && <button type="button" className={s.primary} disabled={blocked} onClick={save}>
          {busy ? '保存中…' : '保存这一步'}</button>}
      </section>;
    })}</div>
    {message && <p role="status">{message}</p>}
    {simulation && !edit && !pending && !editing &&
      <SimulationPanel actor={actor} businessId={businessId} draft={draft} refresh={refresh} onBusy={setBusy} />}
  </>;
}
