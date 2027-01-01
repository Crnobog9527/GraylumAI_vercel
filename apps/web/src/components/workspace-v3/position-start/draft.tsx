/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { AccountReads } from '../account-reads';
import { draftKey, useVerifiedRead } from '../directory-reads';
import { useContext, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import { reportBodyText } from '@repo/api/src/shared/reportData';
import type { ReportDocument } from '@/components/opc/positioning-report/report-document';
import { trpc } from '@/trpc/client';
import { sameVisibleStep, stepProgress, visibleStep, type FieldValue } from '@/components/opc/capture-state';
import { useTurnReport } from '@/components/opc/positioning-report/use-turn-report';
import { ReportDiagnosis } from '@/components/opc/positioning-report/report-diagnosis';
import { ReportDocumentPanel } from '@/components/opc/positioning-report/report-document-panel';
import { workspaceHref } from '../workspace-url';
import { usePositionEdits } from './edits';
import { useGoalTarget } from './goal-target';
import { stepBaseline, useConfirmStep, type DraftData } from './confirmation';
import { PLATFORM_IDS, PLATFORMS } from '../platforms';
import { isSimPositioning, simulatedPlatforms } from './simulation';
import { SimulationPanel } from './simulation-panel';
import { Existing } from './existing';
import { PositionCanvas } from './canvas';
import s from './position.module.css';

type Props = {
  actor: string; existing: boolean; goToGoals?: boolean;
  memoryKey: string; draftId: string; sessionId: string; roundId: string; businessId: string; setDirty: (dirty: boolean) => void;
};
const fresh = { refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false } as const;

export function Draft(props: Props) {
  const { draftId, sessionId, roundId } = props;
  const warm = useVerifiedRead(draftKey(draftId, ''));
  const read = trpc.opc.read.useQuery({ draftId }, { ...fresh, refetchOnMount: !warm && 'always' });
  const draft = read.data as DraftData | undefined;
  const readProblem = read.isError && <p role="alert">暂时无法读取定位草稿。<button onClick={() => void read.refetch()}>重试</button></p>;
  // A dropped connection during simulated publish must not discard the dialog's request ID.
  if (readProblem && (read.error?.data || draft?.snapshot.state !== 'draft' || !isSimPositioning(draft))) return readProblem;
  if (!warm && !read.isFetchedAfterMount) return <p>正在读取定位…</p>;
  if (!draft || draft.draftId !== draftId || draft.sessionId !== sessionId || draft.roundId !== roundId ||
    draft.conversationDeleted || draft.accountRevision) return <p>这份记录目前不能继续填写。</p>;
  const refresh = async () => {
    const next = await read.refetch();
    return next.isError ? null : next.data as DraftData;
  };
  const form = { ...props, draft, refresh };
  if (isSimPositioning(draft)) {
    if (draft.snapshot.state === 'published') return <SimulationPanel {...form} />;
    if (draft.snapshot.state === 'draft') return <Fields {...form} simulation readProblem={readProblem} />;
  }
  return <Current {...form} />;
}

type FormProps = Props & { draft: DraftData; refresh: () => Promise<DraftData | null> };

function Current(props: FormProps) {
  const { sessionId, roundId, businessId, draft, setDirty } = props;
  const { server, status, refetch } = useTurnReport(false, sessionId, roundId);
  const account = useContext(AccountReads);
  const standalone = trpc.user.getEntitlements.useQuery(undefined, { ...fresh, enabled: !account });
  const membership = account?.membership ?? standalone;
  const utils = trpc.useUtils();
  if (server.kind === 'failed') return <p role="alert">暂时无法核对报告。<button onClick={() => void refetch()}>重新读取</button></p>;
  if (server.kind === 'pending') return <p>正在核对已有报告…</p>;
  if (!status || status.state === 'cancelled') return draft.snapshot.state === 'draft'
    ? <Fields {...props} /> : <p>这份定位没有可读取的诊断。</p>;
  if (status.state !== 'completed' || !status.candidate) return <p>报告还没有完成。</p>;
  if (status.restricted) return <PositionCanvas current={2}
    nodes={[null, <ReportDiagnosis key="diagnosis" value={status.diagnosis} refresh={refetch} />]} />;
  if (membership.isError) return <button onClick={() => void membership.refetch()}>重新核对会员资格</button>;
  if (!membership.isFetchedAfterMount) return <p>正在核对会员资格…</p>;
  if (!['pro', 'gold'].includes(membership.data?.level ?? '')) return <p>订阅后可查看完整报告。</p>;
  const finish = () => {
    const href = workspaceHref({ businessId, tab: 'goals', platform: 'all' });
    void Promise.all([utils.workspaceV3.summary.invalidate(), utils.opc.businesses.invalidate(),
      utils.opc.read.invalidate({ draftId: props.draftId })]).finally(() => window.location.replace(href));
  };
  return <ReportPreview key={status.executionId} executionId={status.executionId}>
    <ReportDocumentPanel executionId={status.executionId} fallbackBody={status.body ?? ''}
    generatedComplete busy={false} onUnsaved={setDirty} onTopics={finish} onFinalized={finish} />
  </ReportPreview>;
}

function ReportPreview({ executionId, children }: { executionId: string; children: ReactNode }) {
  const read = trpc.runtime.reportDocument.useQuery({ executionId }, { refetchOnMount: 'always', retry: 1 });
  const doc = read.data as ReportDocument | undefined;
  if (read.isError) return <button type="button" onClick={() => void read.refetch()}>重新读取当前报告</button>;
  if (!read.isFetchedAfterMount || doc?.executionId !== executionId) return <p>正在核对报告版本…</p>;
  const lines = reportBodyText(doc.body).split('\n');
  const titles = lines.filter(line => /^##\s+/.test(line)).map(line => line.replace(/^##\s+/, ''));
  const brief = doc.strategy && !doc.strategy.textEdited.includes('summary') ? doc.strategy.data.data.summary : null;
  return <PositionCanvas current={4} nodes={[null, null, null, <div key="read">
    <div className={s.brief}><h3>30 秒看懂</h3>
      <p className={s.statement}>{brief || lines.find(line => line.trim() && !line.startsWith('#'))?.slice(0, 200)}</p>
    </div>
    <details><summary>目录与完整报告</summary>
      <ol>{titles.map((title, i) => <li key={i}>{title}</li>)}</ol>
      {children}
    </details>
  </div>]} />;
}

function revealFeedback(node: HTMLParagraphElement | null) {
  node?.scrollIntoView({ block: 'nearest' });
}

function Fields({ actor, existing, goToGoals, businessId, draft, draftId, sessionId, roundId,
  refresh, memoryKey, simulation, readProblem }: FormProps & { simulation?: boolean; readProblem?: ReactNode }) {
  const write = trpc.opc.information.useMutation({ retry: false });
  const { edits, change, saved, originals, remember } = usePositionEdits();
  const { abandon } = useGoalTarget();
  const onEdit = () => abandon(draftId);
  const edit = edits.get(memoryKey);
  const [message, notify] = useState('');
  const [messageStep, setMessageStep] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState('');
  const firstChoice = useRef<HTMLButtonElement>(null);
  const platformValue = useId();
  const answer = useRef<HTMLTextAreaElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const [checked, setChecked] = useState('');
  const [focus, setFocus] = useState('');
  const { pending, confirm } = useConfirmStep(draft, memoryKey, refresh, notify, onEdit);
  const { workflow, steps } = draft.snapshot;
  const count = workflow.steps.filter(step => steps[step.id]?.valid && edit?.stepId !== step.id).length;
  const lock = useRef(false);
  // A platform choice and a batch import write values without firing an input event.
  const changeStep = (stepId: string, values: Record<string, FieldValue>) => {
    onEdit();
    const current = edit?.stepId === stepId ? edit : stepBaseline(draft, stepId);
    change(memoryKey, { ...current, stepId, requestId: crypto.randomUUID(), values });
  };
  const save = async () => {
    if (!edit || pending || lock.current) return;
    onEdit();
    lock.current = true;
    setBusy(true);
    setMessageStep(edit.stepId);
    notify('');
    try {
      const { stepId, expectedVersion, requestId, values } = edit;
      await write.mutateAsync({ draftId, stepId, expectedVersion, requestId, values });
      const next = await refresh();
      if (!next || next.draftId !== draftId || next.sessionId !== sessionId || next.roundId !== roundId || next.conversationDeleted
        || next.accountRevision || next.snapshot.steps[edit.stepId]?.version !== edit.expectedVersion + 1) {
        notify('没有核对到刚保存的版本，请保留输入并重新核对。');
        return;
      }
      saved(memoryKey, edit.requestId);
      setEditing('');
      setFocus('');
      notify('这一步的资料已保存到定位草稿。');
    } catch {
      notify('没有确认保存成功。若其他窗口修改了资料，请先复制输入再刷新核对。');
    } finally {
      setBusy(false);
      lock.current = false;
    }
  };
  const fields = workflow.steps.flatMap(step => {
    const info = draft.information[step.id], state = steps[step.id];
    if (!info?.schema || !state) return [];
    const current = edit?.stepId === step.id ? edit : undefined;
    const values = current?.values ?? visibleStep(info).values;
    return info.schema.map(field => {
      const value = values[field.id];
      const modify = editing === step.id || (!!current && state.valid);
      const readOnly = !modify && (state.valid || value?.status === 'confirmed' || value?.status === 'deferred');
      const disabled = busy || !!pending || (!!edit && !current);
      const update = (text: string) => {
        if (readOnly || disabled || lock.current) return;
        notify('');
        changeStep(step.id, { ...values, [field.id]: { value: text, status: text.trim() ? 'provisional' : 'unknown', nature: 'unknown' } });
      };
      return { key: step.id + ':' + field.id, step, field, value: value?.value ?? '', disabled, readOnly, update };
    });
  });
  const available = fields.filter(row => !row.readOnly && !row.disabled);
  const active = available.find(row => row.key === focus) ?? available.find(row => !row.value.trim()) ?? available[0];
  const next = available.find(row => row.key !== active?.key && !row.value.trim());
  const platform = simulation && fields.find(row => row.field.id === 'platform');
  const editPlatform = () => {
    if (!platform || platform.disabled) return;
    if (platform.readOnly) setEditing(platform.step.id);
    setFocus(platform.key);
    notify('');
    requestAnimationFrame(() => firstChoice.current?.focus());
  };
  const coach = active && active === platform ? <PlatformPicker key={active.value} firstChoice={firstChoice}
    value={active.value} accept={selection => {
      active.update(selection);
      const followUp = available.find(row => row.step === active.step && row !== active && !row.value.trim());
      setFocus(followUp?.key ?? active.key);
      requestAnimationFrame(() => (followUp ? answer : saveButton).current?.focus());
    }} /> : active ? <>
    <p className={s.bubble}>{questions[active.field.title] ?? '关于「' + active.field.title + '」，你会怎么描述？'}</p>
    <div className={s.answer}>
      <small>正在填写 · {active.field.title}</small>
      <textarea ref={answer} aria-label="回答教练" maxLength={400} rows={3} placeholder="用自己的话说说…"
        onFocus={() => setFocus(active.key)} value={active.value} onChange={e => active.update(e.target.value)} />
      {active.value.trim() && next && <button type="button" className={s.modify} onClick={() => setFocus(next.key)}>下一项 · {next.field.title}</button>}
    </div>
  </> : <p className={s.bubble}>{count === workflow.steps.length ? '资料已确认，请再核对一次。' : '请确认当前内容，再接着填写。'}</p>;
  const step = active?.step.id;
  const blanks = available.filter(row => row.step.id === step && !row.value.trim()).map(row => row.field);
  const form = <>
    {count < workflow.steps.length && <Existing fields={blanks} active={active} open={existing}
      text={originals.get(memoryKey) ?? ''} onTextChange={text => { onEdit(); remember(memoryKey, text); }}
      importStep={items => {
        if (!step || lock.current || pending || !items.length) return;
        const values = { ...(edit?.values ?? visibleStep(draft.information[step]!).values) };
        for (const { field, value } of items) {
          values[field.id] = { value, status: 'provisional', nature: 'unknown' };
        }
        changeStep(step, values);
        setMessageStep(step);
        notify('已填入这一步。请核对后确认。');
      }} />}
    <p>已确认 {count} / {workflow.steps.length} 步。确认时会一起保存。{!simulation && '暂不生成新报告。'}</p>
    <div className={s.steps}>{workflow.steps.map((step, i) => {
      const { id, title } = step;
      const info = draft.information[id];
      const state = steps[id];
      if (!info?.schema?.length || !state) return null;
      const current = edit?.stepId === id ? edit : undefined;
      const values = current?.values ?? visibleStep(info).values;
      const stale = current && (state.version !== current.expectedVersion || state.reviewVersion !== current.expectedReviewVersion
        || !sameVisibleStep({ values: current.baseline, updates: current.updates }, visibleStep(info)));
      const missing = stepProgress(info, current?.values).missingRequired;
      const dependsOn = workflow.steps.find(other => step.dependsOn?.includes(other.id) && !steps[other.id]?.valid);
      const modify = editing === id || (!!current && state.valid);
      const protectedFields = state.valid || Object.values(values).some(value => value.status === 'confirmed' || value.status === 'deferred');
      const resume = pending?.stepId === id;
      const partial = current && (missing.length > 0 || !!dependsOn);
      const blocked = busy || !!pending || (!!edit && !current);
      return <section key={id}>
        <small>第 {i + 1} 步{state.valid && !current && ' · 已确认'}</small>
        <h3>{title}</h3>
        {fields.filter(row => row.step.id === id).map(row => row === platform ?
          <button key={row.key} className={s.platformField} type="button" aria-label="平台" aria-describedby={platformValue}
            data-active={active === row} disabled={row.disabled} onClick={editPlatform}>
            平台<span id={platformValue}>{row.value || '选择平台'}</span>
          </button> : (
          <label key={row.key} data-active={active?.key === row.key}>{row.field.title}
            <textarea aria-label={row.field.title} value={row.value} rows={1} maxLength={400} readOnly={row.readOnly} disabled={row.disabled}
              placeholder={active?.key === row.key ? '正在聊这一项' : '还没聊到'}
              onFocus={() => setFocus(row.key)} onChange={e => row.update(e.target.value)} />
          </label>
        ))}
        {checked === id && !!missing.length && <p role="alert" className={s.note}>请补充{missing.map(field => '「' + field.title + '」').join('、')}</p>}
        {!state.valid && dependsOn && <p className={s.note}>请先确认「{dependsOn.title}」</p>}
        {modify && <p className={s.note}>确认修改后，依赖这一步的内容需要重新确认。</p>}
        {protectedFields && !current && !pending && <button type="button" className={s.modify} disabled={blocked}
          onClick={() => { setEditing(modify ? '' : id); notify(''); }}>{modify ? '取消修改' : '修改这一步'}</button>}
        {(resume || !state.valid || current) && <button type="button" className={s.primary}
          ref={current && !partial ? saveButton : undefined} disabled={busy || (resume ? pending.running : blocked || !!dependsOn || !draft.projectId)}
          onClick={() => {
            if (!resume && missing.length) {
              notify('');
              setChecked(id);
              setFocus(id + ':' + missing[0]!.id);
              return;
            }
            setChecked('');
            setMessageStep(id);
            void confirm(step).then(done => {
              if (done) { setEditing(''); setFocus(''); }
            });
          }}>
          {resume ? pending.running ? '确认中…' : '重试确认' : '确认这一步'}
        </button>}
        {stale && !busy && !pending &&
          <p role="alert">资料版本已变化。这里保留了你的输入，请先复制内容，再刷新核对。</p>}
        {partial && !resume && <button ref={saveButton} type="button" className={s.modify} disabled={blocked} onClick={save}>
          {busy ? '保存中…' : '暂存草稿'}</button>}
        {message && messageStep === id && <p ref={revealFeedback} role="status">{message}</p>}
      </section>;
    })}</div>
  </>;
  return simulation ? <SimulationPanel actor={actor} businessId={businessId} goToGoals={goToGoals} draft={draft} refresh={refresh} onBusy={setBusy}
    editPlatform={editPlatform} readProblem={readProblem}
    editFirst={() => {
      const first = fields[0];
      if (!first) return;
      setEditing(first.step.id);
      setFocus(first.key);
      requestAnimationFrame(() => answer.current?.focus());
    }}
    form={form} coach={coach} editing={!!edit || !!pending || !!editing} /> : <PositionCanvas current={1} nodes={[form]} coach={coach} />;
}

function PlatformPicker({ firstChoice, value, accept }: {
  firstChoice: Ref<HTMLButtonElement>; value: string; accept: (value: string) => void;
}) {
  const [picked, pick] = useState(() => simulatedPlatforms(value));
  const question = useId();
  return <div className={s.bubble}>
    <p id={question}>打算先在哪些平台做？可以多选，没把握就先选一个，以后随时能加。</p>
    <div className={s.platforms} role="group" aria-labelledby={question}>
      {PLATFORM_IDS.map((id, index) => <button key={id} type="button" ref={index === 0 ? firstChoice : undefined}
        aria-pressed={picked.includes(id)}
        onClick={() => pick(list => list.includes(id) ? list.filter(p => p !== id) : [...list, id])}>
        {PLATFORMS[id].name}
      </button>)}
    </div>
    <button type="button" className={s.primary} disabled={!picked.length}
      onClick={() => accept(picked.map(id => PLATFORMS[id].name).join('、'))}>就这些</button>
  </div>;
}

const questions: Record<string, string> = {
  目标: '你希望这个账号帮你实现什么？先说一个最重要的目标。',
  赛道与内容: '你想围绕什么主题持续创作？',
  人群: '你最想帮哪一群人？他们现在遇到了什么困难？',
  平台: '你准备先在哪个平台发作品？',
  对标: '有哪些账号值得参考？写下名字和你想借鉴的地方。',
  投入与限制: '每周能投入多少时间？还有哪些限制？',
  已有条件: '你已经有了哪些素材、设备或经验？',
};
