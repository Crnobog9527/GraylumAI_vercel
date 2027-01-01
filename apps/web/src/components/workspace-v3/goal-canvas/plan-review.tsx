/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  GROWTH_ERRORS, planCalendar, planConfirmation, planDirect, planIntent, planReceipt, planReview,
  type PlanCalendar, type PlanChange, type PlanConfirmation, type PlanDirect, type PlanIntent, type PlanReview,
} from '@repo/api/src/shared/growth';
import { displayDate } from '../display-date';
import { MonthGrid } from '../positioning/month-grid';
import { PlanDiff, ReminderDiff } from './plan-diff';
import { MonthReplan } from './month-replan';
import { PlanEditor } from './plan-editor';
import { activeGoal, editable, fillGaps, project, reason, title, type Row } from './plan-proposal';
import s from './plan-review.module.css';

type Scope = { actorId: string; businessId: string } & ({ stageId: string } | { workId: string; name: string });
type Props = {
  scope: Scope;
  api: {
    changed?: () => void;
    read: () => Promise<unknown>;
    review: (input: PlanIntent) => Promise<unknown>;
    confirm: (input: PlanConfirmation) => Promise<unknown>;
    receipt: (requestId: string) => Promise<unknown>;
  };
};
type Prepared = { option?: string; view: PlanReview; command: PlanConfirmation; omitted: string[] };
const saved = '已保存，请查看最新安排。';
const errors: Record<string, string> = {
  GROWTH_ALREADY_UNDONE: '这次调整已经撤销。',
  GROWTH_VERSION_CONFLICT: '日期或安排已有变化，请刷新后重新预览。',
  GROWTH_POSITIONING_REQUIRED: '先核对该平台定位。',
  GROWTH_TARGET_PUBLISHED: '作品已有发布记录或正在安排发布，无法更改。',
  GROWTH_TARGET_TAKEN: '试验位置已被占用，无法恢复。',
  GROWTH_NOT_FOUND: '作品、来源或计划已不可用。',
  GROWTH_WORK_PLANNED: '这件作品已加入四周计划，请到计划里改提醒。',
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
  const [queued, queue] = useState<PlanChange[]>([]);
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
    catch (e) {
      const code = e instanceof Error ? e.message : '';
      if (code === 'GROWTH_ALREADY_UNDONE') {
        // A different tab can undo before either preview or confirmation. Never retry the write.
        setBase(undefined);
        try { await load(); }
        catch { return tell('这次调整已经撤销。暂时无法读取最新安排，请刷新。'); }
      }
      tell(errors[code] ?? '暂时无法核对安排，请稍后重试。');
    }
    finally { gate.current = false; wait(false); }
  }
  function forget(requestId: string) {
    if (sessionStorage.getItem(storageKey) === requestId) sessionStorage.removeItem(storageKey);
    remember('');
    setMissing(false);
  }
  async function readCurrent() {
    const data = await api.read();
    const next = 'stageId' in scope ? planCalendar.parse(data) : planDirect.parse(data);
    if (next.businessId !== businessId || ('stageId' in next ? next.stageId !== stageId :
      !('workId' in scope) || next.workId !== scope.workId)) throw conflict();
    return next;
  }
  async function load() {
    setBase(await readCurrent());
  }
  async function finish(id: string, result: unknown) {
    if (planReceipt.parse(result).stageId !== stageId) throw conflict();
    show(undefined);
    edit(undefined);
    setBase(undefined);
    queue([]);
    api.changed?.();
    await load();
    forget(id);
    tell(saved);
  }
  async function recover(id: string, returnToPlan = false) {
    remember(id);
    setMissing(false);
    let result: unknown;
    let unavailable = false;
    try { result = await api.receipt(id); }
    catch (e) {
      if (!(e instanceof Error) || e.message !== 'GROWTH_NOT_FOUND') throw e;
      unavailable = true;
    }
    if (result) return finish(id, result);
    if (!unavailable && !returnToPlan) {
      setMissing(true);
      return tell(unknown);
    }
    if (!unavailable && prepared?.command.requestId === id) {
      // A lost request may yet commit. Preserve this exact confirmation, including its id.
      await readCurrent();
      forget(id);
      return tell('尚未查到保存结果。已保留本次调整，重新确认会沿用原请求号。');
    }
    // Erasure invalidates receipts. Keep the request until a fresh, in-scope read succeeds.
    show(undefined);
    edit(undefined);
    setBase(undefined);
    queue([]);
    api.changed?.();
    await load();
    forget(id);
    tell(unavailable ? '上次提交涉及的内容已不可用，请核对最新安排。' : '尚未收到保存结果，请先核对最新安排。');
  }
  function refresh() {
    return run(async () => {
      const id = sessionStorage.getItem(storageKey);
      if (id) return recover(id);
      edit(undefined);
      queue([]);
      show(undefined);
      setBase(undefined);
      await load();
    });
  }
  const initialRead = useEffectEvent(refresh);
  useEffect(() => { void initialRead(); }, []);
  useEffect(() => { if (!busy) panel.current?.focus(); }, [editor, prepared, pending, busy]);
  function preview(intent: PlanIntent, omitted: string[] = [], option?: string) {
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
      if (option && 'changes' in input && (input.changes.length !== view.changes.length ||
        input.changes.some(c => !view.changes.some(r => r.slotId === c.slotId && !r.remove && !r.workId &&
          (c.op === 'skip' ? r.state === 'skipped' : 'slot' in c && r.state === 'open' && c.slot.plannedOn === r.plannedOn))))) throw conflict();
      show({ view, command, omitted, option });
    });
  }
  function batch(changes: PlanChange[], omitted?: string[], option?: string) {
    if (!calendar) return;
    const { stageId, planRevision, revision } = calendar;
    const group = [...queued, ...changes];
    if (group.length > 100) return tell('一次最多调整 100 条。请先确认这一组。');
    if (new Set(group.map(c => c.slotId)).size !== group.length) return tell('这条已经加入本组，请先移除再调整。');
    return preview({ businessId, stageId, revision, planRevision, changes: group }, omitted, option);
  }
  function save({ command }: Prepared) {
    return run(async () => {
      const { requestId } = command;
      const last = sessionStorage.getItem(storageKey);
      if (last) return recover(last);
      sessionStorage.setItem(storageKey, requestId);
      // Keep the disabled preview and its editor mounted until the server accepts or rejects the write.
      let result;
      try { result = await api.confirm(command); }
      catch (e) {
        const code = e instanceof Error ? e.message : '';
        if (code === 'GROWTH_VERSION_CONFLICT' && (prepared?.option || editor || direct || queued.length) && !('undoOf' in command)) {
          show(undefined);
          forget(requestId);
          throw e;
        }
        if (code === 'GROWTH_ALREADY_UNDONE' || GROWTH_ERRORS.some(c => c === code && c !== 'GROWTH_UNAVAILABLE')) {
          forget(requestId);
          if (code === 'GROWTH_ALREADY_UNDONE' || code === 'GROWTH_NOT_FOUND') {
            show(undefined);
            edit(undefined);
            queue([]);
            setBase(undefined);
          }
          throw e;
        }
        return recover(requestId);
      }
      remember(requestId);
      await finish(requestId, result);
    });
  }
  const view = prepared?.view;
  const label = prepared ? view?.undoOf ? '核对撤销内容' : '核对本次调整' : 'workId' in scope ? '作品提醒' : '四周计划';
  const group = prepared && 'changes' in prepared.command ? prepared.command.changes : null;
  const editing = !!(prepared || queued.length);
  useEffect(() => {
    if (!editing && !editor) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (!editing && !panel.current?.closest('fieldset')?.querySelector('[data-editing=true]')) return;
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [editing, editor]);
  return <section className={s.plan} aria-busy={busy} data-editing={editing}>
    <fieldset disabled={busy}>
      <header>
        <h2 ref={panel} tabIndex={-1}>{label}</h2>
        {!pending && !prepared && !editor && !queued.length && base?.lastChange && (!calendar || calendar.today <= calendar.days[27].day) &&
          <button onClick={() => preview({ businessId, undoOf: base.lastChange! })}>撤销上次调整</button>}
        {pending ? <button onClick={refresh}>核对保存结果</button> :
          !prepared && !editor && !queued.length && !direct && <button onClick={refresh}>刷新</button>}
      </header>
      <div role="status" data-saved={notice === saved}>{notice || (busy ? '正在核对…' : pending ? unknown : '')}</div>
      {(editor || direct || queued.length > 0) && !pending && notice === errors.GROWTH_VERSION_CONFLICT && <p>
        刷新会清空未保存的修改。<button onClick={refresh}>放弃修改并刷新</button>
      </p>}
      {pending && missing && <button onClick={() => run(() => recover(pending, true))}>返回查看最新安排</button>}
      {!pending && prepared && view && <div className={s.editor}>
        {prepared.option && <h3>整月重排 · {prepared.option}</h3>}
        {calendar && <PlanDiff base={calendar} view={view} omitted={prepared.omitted} />}
        {view.reminder && 'workId' in scope &&
          <ReminderDiff name={scope.name} reminder={view.reminder} today={view.today} zone={view.zone} />}
        <footer>
          <button onClick={() => { show(undefined); tell(''); }}>返回</button>
          {group && !prepared.option && !prepared.omitted.length && group.length > queued.length && group.length < 100 &&
            <button onClick={() => { queue(group); edit(undefined); show(undefined); }}>加入本组，继续调整</button>}
          <button className={s.primary} onClick={() => save(prepared)}>{view.undoOf ? '确认撤销' : '确认调整'}</button>
        </footer>
      </div>}
      <div hidden={!!prepared || !!pending}>
        {calendar ? editor ?
        <PlanEditor row={editor === 'add' ? undefined : editor} base={calendar} queued={queued} preview={batch}
          cancel={() => { edit(undefined); tell(''); }} /> :
        <Calendar base={calendar} queued={queued} remove={id => queue(queued.filter(c => c.slotId !== id))}
          edit={row => { tell(''); edit(row); }} batch={batch} /> :
        direct && 'workId' in scope && <DirectReminder key={direct.revision} name={scope.name} direct={direct} preview={preview} />}
      </div>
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

function Calendar({ base, edit, batch, queued, remove }: {
  queued: PlanChange[]; remove: (id: string) => void;
  base: PlanCalendar; edit: (row: Row | 'add') => void; batch: (c: PlanChange[], omitted?: string[], option?: string) => void;
}) {
  const active = base.slots.filter(r => r.state === 'open' || r.state === 'taken');
  const skipped = base.slots.filter(r => r.state === 'skipped');
  const { choices, omitted } = fillGaps(base);
  const { free, reminders } = project(base);
  const ended = base.today > base.days[27].day;
  const full = base.slots.length + queued.filter(c => c.op === 'add').length >= 200;
  const included = (row: Row) => queued.some(c => c.slotId === row.slotId);
  return <>
    {queued.length > 0 && <section>
      <p>本组有 {queued.length} 条未保存。下方日历仍是原计划。</p>
      {queued.map(c => <div key={c.slotId} className={s.line}>
        <span>{'slot' in c ? displayDate(c.slot.plannedOn) + ' · ' + title(c.slot) :
          (c.op === 'skip' ? '跳过' : '重新安排') + ' · ' + title(base.slots.find(r => r.slotId === c.slotId)!)}</span>
        <button onClick={() => remove(c.slotId)}>移出本组</button>
      </div>)}
      <button className={s.primary} onClick={() => batch([])}>预览整组</button>
    </section>}
    <div className={s.line}>
      <span>{active.length} 条计划 · {reminders} 条有效提醒 · 余 {free.length} 天空位 · {base.zone}</span>
      {!ended && !queued.length && choices.length > 0 &&
        <button disabled={choices.length > 100} onClick={() => batch(choices, omitted)}>补排逾期的 {choices.length} 条</button>}
      {!ended && <button disabled={full || !base.goals.some(activeGoal)} className={s.primary} onClick={() => edit('add')}>加题</button>}
    </div>
    {!ended && !queued.length && active.some(editable) && <MonthReplan base={base} preview={batch} />}
    {ended && <p>这段计划已经结束。</p>}
    {!base.goals.some(activeGoal) && <p>请先核对平台定位和目标，再加题。</p>}
    {full && <p>本阶段已满 200 条。</p>}
    {choices.length > 100 && <p>一次最多调整 100 条，请单独调整部分选题后再补排。</p>}
    {!ended && omitted.length > 0 && <details><summary>有 {omitted.length} 条不参加补排</summary>
      {omitted.map((note, i) => <p key={i}>{note}</p>)}</details>}
    <MonthGrid startsOn={base.days[0].day} slots={active} action={r => <>
      {editable(r) && r.plannedOn < base.today && <small className={s.overdue}>已逾期</small>}
      {r.reason && <small>{r.reason === 'protected' && r.publications?.some(p => p.status === 'published')
        ? r.publications.some(p => p.status === 'published' && !p.simulated)
          ? '已发布，无法调整' : '模拟发布成功，无法调整'
        : reason[r.reason]}</small>}
      {!r.reminderEnabled && <small>提醒已关</small>}
      {included(r) ? <small>已加入本组</small> : !ended && (editable(r) || r.reason === 'reminder_only') &&
        <button className={s.link} onClick={() => edit(r)}>{r.state === 'taken' ? '改提醒' : '调整'}</button>}
    </>} />
    {skipped.map(r => <div className={s.line} key={r.slotId}>
      <span>已跳过 · {displayDate(r.plannedOn)} · {title(r)}</span>
      {!ended && !included(r) && <button onClick={() => batch([{ op: 'reopen', slotId: r.slotId, revision: r.revision }])}>重新安排</button>}
    </div>)}
  </>;
}
