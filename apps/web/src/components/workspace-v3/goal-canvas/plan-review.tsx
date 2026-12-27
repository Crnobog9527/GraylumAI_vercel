/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  GROWTH_ERRORS, planCalendar, planConfirmation, planDirect, planIntent, planReceipt, planReview,
  type PlanCalendar, type PlanChange, type PlanConfirmation, type PlanDirect, type PlanIntent, type PlanReview,
} from '@repo/api/src/shared/growth';
import { displayDate } from '../display-date';
import { MonthGrid } from '../positioning/month-grid';
import { PlanDiff } from './plan-diff';
import { PlanEditor } from './plan-editor';
import { editable, fillGaps, project, reason, title, type Row } from './plan-proposal';
import s from './plan-review.module.css';

// No live route until the work locks and erasure paths are integrated.
type Scope = { actorId: string; businessId: string } & ({ stageId: string } | { workId: string; name: string });
type Props = {
  scope: Scope;
  api: {
    read: () => Promise<unknown>;
    review: (input: PlanIntent) => Promise<unknown>;
    confirm: (input: PlanConfirmation) => Promise<unknown>;
    receipt: (requestId: string) => Promise<unknown>;
  };
};
type Prepared = { view: PlanReview; command: PlanConfirmation };
const errors: Record<string, string> = {
  GROWTH_ALREADY_UNDONE: '这次调整已经撤销。',
  GROWTH_VERSION_CONFLICT: '日期或安排已有变化，请刷新后重新预览。',
  GROWTH_POSITIONING_REQUIRED: '先核对该平台定位。',
  GROWTH_TARGET_PUBLISHED: '作品已有发布记录或正在安排发布，无法更改。',
  GROWTH_TARGET_TAKEN: '试验位置已被占用，无法恢复。',
  GROWTH_NOT_FOUND: '作品、来源或计划已不可用。',
  GROWTH_PAST_WEEK_CHANGED: '过去几周的目标不能更改。',
  GROWTH_STAGE_ENDED: '这段计划已经结束。',
  GROWTH_MEMBERSHIP_REQUIRED: '当前会员状态不支持调整计划。',
  GROWTH_INPUT_INVALID: '请核对日期、题目和平台，确保有改动。',
  GROWTH_SLOT_TAKEN: '计划已被接手，请核对最新安排。',
};
const conflict = () => new Error('GROWTH_VERSION_CONFLICT');
const unknown = '还没查到保存结果。请核对这次提交，系统不会自动重发。';

export function PlanWorkspace(props: Props) {
  const { scope } = props;
  const key = ['growth-plan', scope.actorId, scope.businessId, 'stageId' in scope ? 'stage' : 'work',
    'stageId' in scope ? scope.stageId : scope.workId].join('/');
  return <Session key={key} {...props} storageKey={key} />;
}

function Session({ scope, api, storageKey }: Props & { storageKey: string }) {
  const { businessId } = scope;
  const [base, setBase] = useState<PlanCalendar | PlanDirect>();
  const [editor, edit] = useState<Row | 'add'>();
  const [prepared, show] = useState<Prepared>();
  const [notice, tell] = useState('');
  const [busy, wait] = useState(false);
  const [missing, setMissing] = useState(false);
  const [pending, remember] = useState('');
  const gate = useRef(false);
  const panel = useRef<HTMLHeadingElement>(null);
  const calendar = base && 'stageId' in base ? base : undefined;
  const direct = base && 'workId' in base ? base : undefined;
  const stageId = 'stageId' in scope ? scope.stageId : null;

  async function run(action: () => Promise<void>) {
    if (gate.current) return;
    gate.current = true;
    wait(true);
    tell('');
    try { await action(); }
    catch (e) { tell(errors[e instanceof Error ? e.message : ''] ?? '暂时无法核对安排，请刷新后重试。'); }
    finally { gate.current = false; wait(false); }
  }
  function forget(requestId: string) {
    if (sessionStorage.getItem(storageKey) === requestId) sessionStorage.removeItem(storageKey);
    remember('');
    setMissing(false);
  }
  async function load() {
    const data = await api.read();
    const next = 'stageId' in scope ? planCalendar.parse(data) : planDirect.parse(data);
    if (next.businessId !== businessId || ('stageId' in next ? next.stageId !== stageId :
      !('workId' in scope) || next.workId !== scope.workId)) throw conflict();
    setBase(next);
  }
  async function finish(id: string, result: unknown) {
    if (planReceipt.parse(result).stageId !== stageId) throw conflict();
    setBase(undefined);
    await load();
    forget(id);
    tell('已保存，请查看最新安排。');
  }
  async function recover(id: string) {
    remember(id);
    setMissing(false);
    const result = await api.receipt(id);
    if (result) return finish(id, result);
    setMissing(true);
    tell(unknown);
  }
  function refresh() {
    return run(async () => {
      edit(undefined);
      show(undefined);
      const id = sessionStorage.getItem(storageKey);
      if (id) return recover(id);
      await load();
    });
  }
  const initialRead = useEffectEvent(refresh);
  useEffect(() => { void initialRead(); }, []);
  useEffect(() => { if (!busy) panel.current?.focus(); }, [editor, prepared, pending, busy]);
  function preview(intent: PlanIntent) {
    return run(async () => {
      const input = planIntent.parse(intent);
      const view = planReview.parse(await api.review(input));
      if (!base || view.businessId !== businessId || view.stageId !== stageId || view.today !== base.today ||
        view.zone !== base.zone || view.undoOf !== ('undoOf' in intent ? intent.undoOf : null)) throw conflict();
      if (calendar && (view.revision !== calendar.revision || view.planRevision !== calendar.planRevision ||
          view.reminder || !view.changes.length)) throw conflict();
      if (direct && (direct.workId !== view.reminder?.workId || direct.reminderOn !== view.reminder.before)) throw conflict();
      const command = planConfirmation.parse({ ...input, requestId: crypto.randomUUID(),
        previewHash: view.previewHash, trialIds: view.trials.map(t => t.id) });
      show({ view, command });
    });
  }
  function batch(changes: PlanChange[]) {
    if (!calendar) return;
    const { stageId, planRevision, revision } = calendar;
    return preview({ businessId, stageId, revision, planRevision, changes });
  }
  function save({ command }: Prepared) {
    return run(async () => {
      const { requestId } = command;
      const last = sessionStorage.getItem(storageKey);
      if (last) return recover(last);
      sessionStorage.setItem(storageKey, requestId);
      show(undefined);
      edit(undefined);
      remember(requestId);
      let result;
      try { result = await api.confirm(command); }
      catch (e) {
        const code = e instanceof Error ? e.message : '';
        if (code === 'GROWTH_ALREADY_UNDONE' || GROWTH_ERRORS.some(c => c === code && c !== 'GROWTH_UNAVAILABLE')) {
          forget(requestId);
          setBase(undefined);
          throw e;
        }
        return recover(requestId);
      }
      await finish(requestId, result);
    });
  }
  const view = prepared?.view;
  const label = prepared ? view?.undoOf ? '核对撤销内容' : '核对本次调整' : direct ? '作品提醒' : '四周计划';
  return <section className={s.plan} aria-busy={busy}>
    <fieldset disabled={busy}>
      <header>
        <h2 ref={panel} tabIndex={-1}>{label}</h2>
        {!pending && !prepared && !editor && base?.lastChange && (!calendar || calendar.today <= calendar.days[27].day) &&
          <button onClick={() => preview({ businessId, undoOf: base.lastChange! })}>撤销上次调整</button>}
        <button onClick={refresh}>{pending ? '核对保存结果' : '刷新'}</button>
      </header>
      <div role="status">{notice || (busy ? '正在核对…' : pending ? unknown : '')}</div>
      {pending && missing && <button onClick={() => run(async () => {
        // A failed read never clears a pending submission. Re-read before leaving an unconfirmed edit.
        const result = await api.receipt(pending);
        if (result) return finish(pending, result);
        await load();
        forget(pending);
        tell('尚未收到保存结果，请先核对最新安排。');
      })}>返回查看最新安排</button>}
      {!pending && prepared && view && <div className={s.editor}>
        {calendar && <PlanDiff base={calendar} view={view} />}
        {view.reminder && <p>提醒日　{view.reminder.before ?? '已关闭'} → {view.reminder.after ?? '已关闭'} · {view.zone}</p>}
        <footer>
          <button onClick={() => { show(undefined); tell(''); }}>返回</button>
          <button className={s.primary} onClick={() => save(prepared)}>{view.undoOf ? '确认撤销' : '确认调整'}</button>
        </footer>
      </div>}
      {!pending && <div hidden={!!prepared}>
        {calendar ? editor ?
        <PlanEditor row={editor === 'add' ? undefined : editor} base={calendar} preview={batch}
          cancel={() => { edit(undefined); tell(''); }} /> :
        <Calendar base={calendar} edit={row => { tell(''); edit(row); }} batch={batch} /> :
        direct && 'workId' in scope && <DirectReminder key={direct.revision} name={scope.name} direct={direct} preview={preview} />}
      </div>}
    </fieldset>
  </section>;
}

function DirectReminder({ name, direct, preview }: {
  name: string; direct: PlanDirect; preview: (intent: PlanIntent) => void;
}) {
  const { businessId, workId, revision, reminderOn, zone, today } = direct;
  const [date, setDate] = useState(reminderOn ?? '');
  const request = (value: string | null) => preview({ businessId, workId, revision, reminderOn: value });
  return <form className={s.editor} onSubmit={e => {
    e.preventDefault();
    if (date && date !== reminderOn) request(date);
  }}>
    <h3>{name}</h3>
    <label>提醒日 · {zone}<input type="date" min={today} required value={date} onChange={e => setDate(e.target.value)} /></label>
    <small>当前{reminderOn ? '提醒日为 ' + reminderOn : '没有提醒'}。修改提醒不改变作品的发布时间。</small>
    <footer>
      {reminderOn && <button type="button" onClick={() => request(null)}>关闭提醒</button>}
      <button className={s.primary} disabled={!date || date === reminderOn}>预览提醒</button>
    </footer>
  </form>;
}

function Calendar({ base, edit, batch }: {
  base: PlanCalendar; edit: (row: Row | 'add') => void; batch: (c: PlanChange[]) => void;
}) {
  const active = base.slots.filter(r => r.state === 'open' || r.state === 'taken');
  const skipped = base.slots.filter(r => r.state === 'skipped');
  const { choices, omitted } = fillGaps(base);
  const { free, reminders } = project(base);
  const ended = base.today > base.days[27].day;
  const full = base.slots.length >= 200;
  return <>
    <div className={s.line}>
      <span>{active.length} 条计划 · {reminders} 条有效提醒 · 余 {free.length} 天空位 · {base.zone}</span>
      {!ended && choices.length > 0 && <button disabled={choices.length > 100} onClick={() => batch(choices)}>补排逾期的 {choices.length} 条</button>}
      {!ended && <button disabled={full || !base.goals.some(g => g.ready)} className={s.primary} onClick={() => edit('add')}>加题</button>}
    </div>
    {ended && <p>这段计划已经结束。</p>}
    {!base.goals.some(g => g.ready) && <p>请先核对平台定位和目标，再加题。</p>}
    {full && <p>本阶段已满 200 条。</p>}
    {choices.length > 100 && <p>一次最多调整 100 条，请单独调整部分选题后再补排。</p>}
    {!ended && omitted.length > 0 && <details><summary>有 {omitted.length} 条不参加补排</summary>
      {omitted.map((note, i) => <p key={i}>{note}</p>)}</details>}
    <MonthGrid startsOn={base.days[0].day} slots={active} action={r => <>
      {(r.reason || !r.reminderEnabled) && <small>{r.reason ? reason[r.reason] : ''}{!r.reminderEnabled && ' 提醒已关'}</small>}
      {!ended && (editable(r) || r.reason === 'reminder_only') &&
        <button className={s.link} onClick={() => edit(r)}>{r.state === 'taken' ? '改提醒' : '调整'}</button>}
    </>} />
    {skipped.map(r => <div className={s.line} key={r.slotId}>
      <span>已跳过 · {displayDate(r.plannedOn)} · {title(r)}</span>
      {!ended && <button onClick={() => batch([{ op: 'reopen', slotId: r.slotId, revision: r.revision }])}>重新安排</button>}
    </div>)}
  </>;
}
