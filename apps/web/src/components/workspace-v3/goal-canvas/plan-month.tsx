/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useImperativeHandle, useLayoutEffect, useRef, useState, type MouseEvent, type Ref } from 'react';
import { X } from 'lucide-react';
import { GROWTH_ERRORS, slotsSaveInput, type GrowthSummary, type GrowthPlatform } from '@repo/api/src/shared/growth';
import { trpc } from '@/trpc/client';
import { displayDate } from '../display-date';
import { PlanDialog } from './plan-dialog';
import { planSlots, type Slot } from '../delivery/plan';
import type { LoopPageProps } from '../loop-page';
import { PLATFORMS } from '../platforms';
import { MonthGrid } from '../positioning/month-grid';
import month from '../positioning/month-grid.module.css';
import { conflict, edits, matches, remaining, shortName, skipReason, swaps, vacancies, type Request } from './plan-changes';
import { useGoalReads } from '../account-reads';
import goals from './goals.module.css';
import s from './plan-month.module.css';

type Draft = { title: string; direction: string; target: GrowthPlatform };
type Selection = { base: GrowthSummary; slot?: Slot; platforms: GrowthPlatform[]; version: string; draft?: Draft };
// The workspace remounts the goals page on each filter change. Retain only unconfirmed
// submissions in this tab, with the exact preview they came from, until the read-back.
const unresolved = new Map<string, { selection: Selection; request: Request }>();
const saved = '计划已更新。';
const names = (platforms: GrowthPlatform[]) => platforms.map(p => PLATFORMS[p].name).join('、');
const uncertain = '保存结果待核对。还没查到这次调整，请再次核对。';

function outside(event: MouseEvent<HTMLDialogElement>) {
  if (event.target !== event.currentTarget) return false;
  const rect = event.currentTarget.getBoundingClientRect();
  return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
}

export function PlanMonth({ page }: { page: LoopPageProps }) {
  const { businessId, stage, planActorId } = page.facts;
  if (stage && planActorId && !page.readOnly) {
    return <PlanDialog key={stage.id} actorId={planActorId} businessId={businessId} stageId={stage.id} />;
  }
  return <SingleMonth page={page} />;
}

function SingleMonth({ page }: { page: LoopPageProps }) {
  const { facts, readOnly, view } = page;
  const { stage, businessId } = facts;
  const { brands } = useGoalReads();
  const brand = brands.data?.find(b => b.businessId === businessId && !b.isArchived);
  const version = !readOnly && !brands.isError && brands.isFetchedAfterMount && brand?.drafts.length
    ? brand.currentSourceVersionId : null;
  const waiting = unresolved.get(businessId);
  const initial = waiting?.request.stageId === stage?.id ? waiting : undefined;
  const [selection, select] = useState<Selection | undefined>(initial?.selection);
  const drafts = useRef(new Map<string, Draft>());
  const trigger = useRef(initial?.selection.slot?.id ?? 'add');
  const [notice, notify] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const leave = useRef<HTMLDialogElement>(null);
  const dirty = useRef(false);
  const discard = useRef(false);
  const backdrop = useRef(false);
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Request | undefined>(initial?.request);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (!selection && dialog.current?.open) {
      const button = dialog.current.querySelector<HTMLButtonElement>('[data-plan-action="' + CSS.escape(trigger.current) + '"]');
      (notice ? heading.current : button ?? heading.current)?.focus();
    }
  }, [selection, notice]);
  const unsaved = () => dirty.current || drafts.current.size > 0;
  // Repeated Escape can bypass a dialog's cancel event. Focus can also be on
  // body after disabling the submit button, so intercept before native dismissal.
  useLayoutEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !dialog.current?.open) return;
      if (!busy && (pending || !unsaved())) return;
      event.preventDefault();
      if (busy || event.repeat) return;
      if (leave.current?.open) leave.current.close();
      else leave.current?.showModal();
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [busy, pending]);
  if (!stage) return null;
  const slots = planSlots(facts, view.platform);
  const platforms = facts.goals.filter(g => g.positioningVersionId === version && g.weeks.some(n => n > 0))
    .map(g => g.platform);
  const targets = platforms.filter(p => view.platform === 'all' || p === view.platform);
  const editable = !!version && targets.length > 0 && remaining(facts).length > 0;
  const start = (slot?: Slot) => {
    if (!editable || !version) return;
    notify('');
    trigger.current = slot?.id ?? 'add';
    const draft = drafts.current.get(trigger.current);
    drafts.current.delete(trigger.current);
    select({ base: facts, slot, platforms: targets, version, draft });
  };
  const back = (message = '', draft?: Draft) => {
    if (draft) drafts.current.set(trigger.current, draft);
    if (pending && unresolved.get(businessId)?.request.requestId === pending.requestId) unresolved.delete(businessId);
    setPending(undefined);
    select(undefined);
    notify(message);
  };
  const close = () => {
    if (busy) return;
    if (!pending && unsaved()) leave.current?.showModal();
    else dialog.current?.close();
  };
  return <>
    <button className={goals.link} onClick={() => dialog.current?.showModal()}>看整个月</button>
    <dialog className={month.dialog + ' ' + s.dialog} ref={dialog} aria-label="四周计划"
      onPointerDown={e => { backdrop.current = outside(e); }}
      onClick={e => { if (backdrop.current && outside(e)) close(); }}
      onCancel={e => { e.preventDefault(); close(); }}
      onClose={event => {
        const monthDialog = event.currentTarget;
        if (!monthDialog.isConnected || monthDialog.open) return;
        // Native close can run after preflight finishes but before React paints the enabled buttons.
        if (running.current || (!discard.current && !pending && unsaved())) {
          leave.current?.close();
          monthDialog.showModal();
          if (!running.current) leave.current?.showModal();
          return;
        }
        discard.current = false;
        if (!pending) {
          drafts.current.clear();
          back();
        }
      }}>
      <header>
        <h3 ref={heading} tabIndex={-1}>四周计划</h3>
        {!selection && editable && <div className={s.desktop}>
          {facts.slots.length >= 200 ? <small>本阶段已满 200 条</small> :
            <button type="button" data-plan-action="add" className={s.primary} onClick={() => start()}>加题</button>}
        </div>}
        <button type="button" aria-label="关闭" disabled={busy} onClick={close}><X size={17} /></button>
      </header>
      {selection ? <PlanEditor dirty={dirty} selection={selection} facts={facts} allowed={version === selection.version}
        running={running} busy={busy} setBusy={setBusy} pending={pending} setPending={setPending} back={back} /> : <>
        {notice && <p className={s.notice} role="status" data-saved={notice === saved}>{notice}</p>}
        <MonthGrid startsOn={stage.startsOn} slots={slots} action={slot => {
          if (!editable) return null;
          const reason = skipReason(facts, slot) || (slot.platforms.some(p => !platforms.includes(p)) ? '请先核对目标' : '');
          return <div className={s.desktop}>{reason ? <small>{reason} · 暂不能调整</small> :
            <button type="button" data-plan-action={slot.id} className={s.edit} onClick={() => start(slot)}>调整安排</button>}</div>;
        }} />
      </>}
    </dialog>
    <dialog ref={leave} className={month.dialog + ' ' + s.dialog + ' ' + s.leave} role="alertdialog" aria-label="有未保存的修改">
      <section className={s.editor}>
        <h2>有未保存的修改</h2>
        <p>放弃后，刚才的修改会丢失，原计划保持不变。</p>
        <footer>
          <button className={s.primary} onClick={() => leave.current?.close()}>继续编辑</button>
          <button onClick={() => { discard.current = true; leave.current?.close(); dialog.current?.close(); }}>放弃修改</button>
        </footer>
      </section>
    </dialog>
  </>;
}

function PlanEditor({ dirty, selection, facts, allowed, back, running, busy, setBusy, pending, setPending }: {
  dirty: Ref<boolean>; selection: Selection; facts: GrowthSummary; allowed: boolean; back: (msg?: string, draft?: Draft) => void;
  running: { current: boolean }; busy: boolean; setBusy: (value: boolean) => void; pending?: Request; setPending: (request?: Request) => void;
}) {
  const { base, slot, platforms, version, draft } = selection;
  const { businessId, stage } = base;
  const utils = trpc.useUtils();
  const save = trpc.growth.saveSlots.useMutation({ retry: false });
  const first = pending?.changes[0];
  const prior = first && 'slot' in first ? first.slot : undefined;
  const [id] = useState(() => first?.slotId ?? slot?.id ?? crypto.randomUUID());
  const [title, setTitle] = useState(prior?.title ?? draft?.title ?? slot?.title ?? '');
  const [direction, setDirection] = useState(prior?.direction ?? draft?.direction ?? slot?.direction ?? '');
  const [target, setTarget] = useState(prior?.platforms[0] ??
    (draft && platforms.includes(draft.target) ? draft.target : platforms[0]!));
  const [day, setDay] = useState(prior?.plannedOn ?? (slot && slot.plannedOn >= base.today ? slot.plannedOn : ''));
  const [swap, setSwap] = useState(pending?.changes[1]?.slotId ?? '');
  const [request, preview] = useState(pending);
  const [error, warn] = useState('');
  const active = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const selected = slot?.platforms ?? [target];
  const slots = planSlots(base, 'all');
  const free = vacancies(base, selected);
  const choices = slot ? swaps(base, slots, slot).filter(row =>
    row.platforms.some(p => platforms.includes(p)) && row.platforms.every(p =>
      base.goals.some(g => g.platform === p && g.positioningVersionId === version && g.weeks.some(n => n > 0)))) : [];
  const other = choices.find(row => row.id === swap);
  const plannedOn = day || free[0] || '';
  // Compare displayed values. For a new or overdue item the first free day is a default, not an edit.
  const [initialDay] = useState(plannedOn);
  const changed = !!request || !!swap || plannedOn !== initialDay || title !== (slot?.title ?? '') ||
    direction !== (slot?.direction ?? '') || (!slot && target !== platforms[0]);
  useImperativeHandle(dirty, () => changed, [changed]);
  const fields = { plannedOn, title: title.trim() || null, direction: direction.trim() || null, platforms: selected };
  const changes = edits(id, fields, other, slot);
  const invalid = !other && (!plannedOn || (!fields.title && (!slot || slot.title)) ||
    (slot && plannedOn === slot.plannedOn && fields.title === slot.title));
  const accessChanged = (pending ? '保存结果待核对。' : '没有保存。') + '会员资格或定位已变化，请重新核对。';
  const stale = !allowed ? accessChanged :
    !plannedOn ? '本阶段没有可用的提醒日。' : conflict(base, facts, changes);
  const group = changes.length === 2;
  const keep = !other && title !== (slot?.title ?? '') ? { title, direction, target } : undefined;
  useLayoutEffect(() => {
    active.current = !stale;
    return () => { active.current = false; };
  }, [stale]);
  useLayoutEffect(() => { heading.current?.focus(); }, [request]);

  const read = () => utils.client.growth.summary.query({ businessId });
  const show = (latest: GrowthSummary) => utils.growth.summary.setData({ businessId }, latest);
  const reconcile = (latest: GrowthSummary, command: Request) => {
    if (latest.businessId !== businessId || latest.stage?.id !== command.stageId ||
        latest.stage.planRevision <= command.expectedPlanRevision) return false;
    if (unresolved.get(businessId)?.request.requestId === command.requestId) unresolved.delete(businessId);
    show(latest);
    back(matches(latest, command) ? saved : '计划已有其他调整，请核对最新安排。');
    return true;
  };
  const check = async () => {
    if (running.current || (!pending && (invalid || stale))) return;
    const dialog = heading.current?.closest('dialog');
    if (!dialog?.open) return;
    let interrupted = false;
    const interrupt = () => { interrupted = true; };
    dialog.addEventListener('close', interrupt);
    running.current = true;
    setBusy(true);
    warn('');
    try {
      const [brands, member] = await Promise.all([utils.client.opc.businesses.query(), utils.client.user.getEntitlements.query()]);
      // This must be the last await before saveSlots. A trial can be accepted during the other reads.
      const latest = await read();
      // A forced close cancels this check even if the draft was already reopened.
      if (interrupted || !dialog.open || !dialog.isConnected) return;
      if (latest.businessId !== businessId) return warn('未能核对当前品牌，请刷新后重试。');
      if (pending && reconcile(latest, pending)) return;
      const problem = conflict(base, latest, changes);
      if (problem) {
        show(latest);
        if (pending) return back('无法确认上次的保存结果。' + problem, keep);
        return back('没有保存。' + problem, keep);
      }
      if (!active.current) return;
      if (!['pro', 'gold'].includes(member.level) ||
          !brands.some(b => !b.isArchived && b.businessId === businessId && b.drafts.length && b.currentSourceVersionId === version)) {
        void utils.user.getEntitlements.invalidate();
        void utils.opc.businesses.invalidate();
        return warn(accessChanged);
      }
      if (!request) {
        const parsed = slotsSaveInput.safeParse({ businessId, stageId: stage?.id,
          expectedPlanRevision: stage?.planRevision, requestId: crypto.randomUUID(), changes });
        if (!parsed.success) return warn('无法保存这份安排，请检查题目、方向和日期。');
        return preview(parsed.data);
      }
      unresolved.set(businessId, { selection, request });
      setPending(request);
      try {
        await save.mutateAsync(request);
      } catch (e) {
        if (e instanceof Error && GROWTH_ERRORS.some(code => code !== 'GROWTH_UNAVAILABLE' && code === e.message)) {
          if (unresolved.get(businessId)?.request.requestId === request.requestId) unresolved.delete(businessId);
          const result = await read().catch(() => null);
          if (result?.businessId === businessId) show(result);
          if (e.message === 'GROWTH_POSITIONING_REQUIRED' && stage?.number === 1 && !stage.planRevision)
            return back('本次调整未保存。请先核对各平台目标并确认首月计划，再单独加题。', keep);
          return back('本次调整未保存，请核对最新计划和会员资格后再试。', keep);
        }
      }
      const result = await read().catch(() => null);
      if (!result || !reconcile(result, request)) warn(uncertain);
    } catch {
      warn(pending ? uncertain : '暂时无法核对计划，请稍后重试。');
    } finally {
      dialog.removeEventListener('close', interrupt);
      running.current = false;
      setBusy(false);
    }
  };
  return <section className={s.editor}>
    <h2 tabIndex={-1} ref={heading}>{request ? group ? '互换这两条的提醒日' : '确认新的安排' : slot ? '调整安排' : '加题'}</h2>
    {pending && !busy && <p role="alert">{error || stale || uncertain}</p>}
    <p>按{stage?.timeZone === 'Asia/Shanghai' ? '上海时间' : stage?.timeZone}提醒，不会自动发布。</p>
    {request ? <>
      {changes.map(change => {
        const old = slots.find(row => row.id === change.slotId);
        const next = change.slot;
        return <div key={change.slotId} className={s.compare}>
          <small>{names(next.platforms)} · {next.direction || '方向待定'}</small>
          <p>{old ? displayDate(old.plannedOn) : '新增'} → {displayDate(next.plannedOn)}</p>
          {old && next.title !== old.title && <del>{old.title || '题目待定'}</del>}
          <strong>{next.title || '题目待定'}</strong>
          <small>剩余空位 {vacancies(base, next.platforms).length} 天 → {vacancies(base, next.platforms, changes).length} 天</small>
        </div>;
      })}
      <p>全部平台共 {slots.length} 条 → {slots.length + (slot ? 0 : 1)} 条。已安排的试验不变。</p>
    </> : <fieldset disabled={busy}>
      {slot ? <p>{names(selected)} · {slot.direction || '方向待定'} · 原定 {displayDate(slot.plannedOn)}</p> :
        <label>平台<select value={target} onChange={e => { setTarget(e.target.value as GrowthPlatform); setDay(''); }}>
          {platforms.map(p => <option key={p} value={p}>{PLATFORMS[p].name}</option>)}</select></label>}
      <label>题目 <small>{title.length} / 200</small>
        <textarea rows={3} value={title} maxLength={200} disabled={!!other} aria-label="题目" onChange={e => setTitle(e.target.value)} />
      </label>
      {!slot && <label>方向（选填）<input value={direction} maxLength={80} onChange={e => setDirection(e.target.value)} /></label>}
      <label>提醒日<select aria-label="提醒日" value={swap || plannedOn} onChange={e => {
        const value = e.target.value;
        const exchange = choices.some(row => row.id === value);
        setSwap(exchange ? value : '');
        if (!exchange) setDay(value);
      }}>
        {slot && slot.plannedOn >= base.today && <option value={slot.plannedOn}>{displayDate(slot.plannedOn)}（原定）</option>}
        {free.length > 0 && <optgroup label="空位">{free.map(date => <option key={date} value={date}>{displayDate(date)}</option>)}</optgroup>}
        {!!choices.length && <optgroup label="互换提醒日" disabled={title !== (slot?.title ?? '')}>
          {choices.map(row => <option key={row.id} value={row.id}>互换 · {displayDate(row.plannedOn)} · {shortName(row)}</option>)}
        </optgroup>}
        {!plannedOn && <option value="">本阶段没有空位</option>}
      </select></label>
      {other && <p>与「{shortName(other)}」互换，只交换提醒日。</p>}
      {!!choices.length && !other && title === (slot?.title ?? '') && <p>想互换两条？在提醒日里选「互换提醒日」。</p>}
      {!!choices.length && title !== (slot?.title ?? '') && <p>互换仅调整提醒日。请先保存题目或改回原题。</p>}
    </fieldset>}
    {!pending && (error || stale) && <p role="alert">{error || stale}</p>}
    <footer>
      {!pending && <button disabled={busy} onClick={() => back('', stale ? keep : undefined)}>先不改</button>}
      {request && !pending && <button disabled={busy} onClick={() => { preview(undefined); warn(''); }}>返回修改</button>}
      <button className={s.primary} disabled={busy || (!pending && (!!invalid || !!stale))} onClick={check}>
        {busy ? '核对中…' : pending ? '再次核对并重试' : request ? '确认调整' : '预览调整'}
      </button>
    </footer>
  </section>;
}
