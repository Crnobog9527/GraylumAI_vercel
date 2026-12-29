/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { firstOpenWeek, goalsAcceptInput, stageWeek, type GrowthSummary } from '@repo/api/src/shared/growth';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { trpc } from '@/trpc/client';
import { migrate, obsolete, outcome, receiptQuery, recover, remember, sameStage, type Scope } from './pending';
import { PLATFORMS } from '../platforms';
import type { PlatformScope } from '../workspace-types';
import actions from '../positioning/plan-dialog.module.css';
import { adjustment, changed, formatGoal, resolution, sum, type Goal, type Request } from './adjustment';
import { needsReconfirmation } from '../platform-position/goals';
import { useGoalReads } from '../account-reads';
import s from './goals.module.css';

type Props = { facts: GrowthSummary; scope: PlatformScope; platforms: Goal['platform'][]; readOnly?: boolean; positioning: () => void };
const name = (goal: Pick<Goal, 'platform'>) => PLATFORMS[goal.platform].name;
const unavailable = '无法核对会员资格或定位定稿，已暂停提交。';
const expired = '会员资格已变化，已暂停提交。';
const uncertain = '暂时无法核对保存结果。再次核对会先查结果，不会重复保存。';
const stale = '定位已变化，请回到定位画布重新确认目标。';

export function AdjustGoal(props: Props & { actor: string }) {
  const { stage, businessId } = props.facts;
  if (!stage) return null;
  return <Current key={props.actor + businessId + stage.id} {...props} />;
}

function Current({ facts, scope, platforms, readOnly, positioning, actor }: Props & { actor: string }) {
  const { businessId, stage } = facts;
  const { brands } = useGoalReads();
  const brand = brands.data?.find(row => row.businessId === businessId && !row.isArchived);
  const version = !brands.isError && brands.isFetchedAfterMount && brand?.drafts.length ? brand.currentSourceVersionId : null;
  const [identity] = useState<Scope>(() => ({ actor, businessId, stage: stage! }));
  const [pending, setPending] = useState<Request | null>(() => recover(identity)[0] ?? null);
  useEffect(() => migrate(identity), [identity]);
  // A summary can confirm a write before its receipt arrives. Never let a late receipt close a newer editor.
  const activeId = useRef(pending?.requestId);
  const lock = (request: Request) => {
    activeId.current = request.requestId;
    remember(identity, request);
    setPending(request);
  };
  const [editing, edit] = useState<Goal | null>(null);
  const [notice, notify] = useState('');
  const trigger = useRef<HTMLButtonElement | null>(null);
  const finish = useCallback((command: Request, message: string) => {
    if (activeId.current !== command.requestId) return;
    remember(identity, command, true);
    const next = recover(identity).find(r => r.requestId !== command.requestId) ?? null;
    activeId.current = next?.requestId;
    setPending(next);
    edit(null);
    notify(message);
  }, [identity]);

  if (!stage) return null;
  const targets: Goal[] = facts.goals.filter(goal => scope === 'all' || goal.platform === scope);
  for (const platform of platforms) {
    if ((scope !== 'all' && scope !== platform) || targets.some(goal => goal.platform === platform)) continue;
    targets.push({ platform, version: 0, weeks: [0, 0, 0, 0], positioningVersionId: version, bindingId: facts.bindings?.[platform] });
  }
  const ended = firstOpenWeek(stage.startsOn, facts.today) > 4;
  const editable = targets.filter(goal => version && !needsReconfirmation(facts, goal, version));
  const start = (goal: Goal, button: HTMLButtonElement) => {
    trigger.current = button;
    notify('');
    edit(goal);
  };

  if (ended) return <p>本阶段已结束，请在阶段回看中核对历史调整。</p>;
  const original = pending?.goals[0];
  return <>
    {pending && <Reconcile request={pending} facts={facts} finish={finish} />}
    {notice && <p role="status" data-warning={notice.includes('未保存') || notice === stale || notice === unavailable}>
      {notice}{notice === stale && !readOnly && editable.length === targets.length &&
        <button className={s.link} onClick={positioning}>回定位画布重新确认</button>}
    </p>}
    {original ? <p role="status" data-warning="true">{name(original)} 目标保存结果待核对。{' '}
      <button className={s.link} onClick={e => start({ ...original, version: original.expectedVersion }, e.currentTarget)}>查看这次调整</button>
    </p> : !readOnly && targets.length > 0 && (
      !brands.isFetchedAfterMount ? <p>正在核对定位…</p> :
      brands.isError ? <p>暂时无法核对定位。<button className={s.link} onClick={() => void brands.refetch()}>重试</button></p> :
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {editable.map(goal =>
          <button key={goal.platform} className={s.link} disabled={brands.isFetching}
            onClick={e => start(goal, e.currentTarget)}>{sum(goal.weeks) ? '调整' : '设置'} {name(goal)} 目标</button>)}
        {editable.length < targets.length && <p>
          {!version ? '暂无可核对的定位定稿。' : editable.length ? '部分目标仍关联旧定位。' : '目标仍关联旧定位。'}
          <button className={s.link} onClick={positioning}>回定位画布重新确认</button></p>}
      </div>
    )}
    {editing && <Editor facts={facts} goal={editing} version={version} readOnly={readOnly}
      pending={pending} lock={lock} positioning={positioning}
      finish={finish} close={() => edit(null)} restoreFocus={() => trigger.current?.focus()} />}
  </>;
}

type EditorProps = Pick<Props, 'facts' | 'readOnly' | 'positioning'> & {
  goal: Goal;
  version: string | null;
  pending: Request | null;
  lock: (request: Request) => void;
  finish: (request: Request, message: string) => void;
  close: () => void;
  restoreFocus: () => void;
};

function finishReceipt(request: Request, result: string | null, finish: EditorProps['finish'], utils: ReturnType<typeof trpc.useUtils>) {
  if (result !== obsolete && !result?.startsWith('已保存 · ')) return false;
  finish(request, result === obsolete ? obsolete : name(request.goals[0]) + ' 目标已保存（' + result.slice('已保存 · '.length) + '）。');
  void utils.growth.summary.invalidate({ businessId: request.businessId });
  if (result === obsolete) void utils.opc.businesses.invalidate();
  return true;
}

function Reconcile({ request, facts, finish }: Pick<EditorProps, 'facts' | 'finish'> & { request: Request }) {
  const utils = trpc.useUtils();
  const { businessId, stage } = facts;
  useEffect(() => {
    const timer = window.setInterval(() => void utils.growth.summary.invalidate({ businessId }), 60000);
    return () => window.clearInterval(timer);
  }, [businessId, utils]);
  useEffect(() => {
    if (!stage) return;
    let live = true;
    void utils.client.growth.stageReceipts.query(receiptQuery(stage.id, request, facts.bindings))
      .then(page => {
        if (!live || page.stage.id !== stage.id) return;
        const result = outcome(page, request);
        if (finishReceipt(request, result, finish, utils)) return;
        if (page.stage.ended || page.stage.revision > stage.revision) {
          void utils.growth.summary.invalidate({ businessId });
          return;
        }
        if (result && !result.includes('待查') && resolution(facts, request)) {
          const target = name(request.goals[0]) + ' 目标';
          const message = result.startsWith('现值一致') ? target + '已是你要改的数，但没查到那次保存的记录。请以当前目标为准。'
            : '本阶段目标已更新，之前那次调整不再继续，请以当前目标为准。';
          finish(request, message);
        }
      }).catch(() => {
        // Even offline, an authenticated newer revision proves the old command can no longer write.
        if (live && resolution(facts, request))
          finish(request, '本阶段目标已更新，之前那次调整不再继续。原结果请到阶段回看核对。');
      });
    return () => { live = false; };
  }, [request, businessId, stage, facts, finish, utils]);
  return null;
}

function Editor({ facts, goal, version, readOnly, pending, lock, finish, close, restoreFocus, positioning }: EditorProps) {
  const { businessId } = facts;
  const utils = trpc.useUtils();
  const save = trpc.growth.acceptGoals.useMutation({ retry: false });
  const adding = sum(goal.weeks) === 0;
  const [total, setTotal] = useState(adding ? '' : String(sum(goal.weeks)));
  const [preview, setPreview] = useState<{ request: Request; today: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false);
  const title = useRef<HTMLHeadingElement>(null);
  const unit = PLATFORMS[goal.platform].reach === 'views' ? '播放' : '展示';
  const command = pending ?? preview?.request;
  const next = command?.goals[0].weeks;
  const candidate = adjustment(facts, goal, total, version);
  const current = facts.goals.find(row => row.platform === goal.platform);
  const blocked = readOnly ? expired : !version ? unavailable : needsReconfirmation(facts, goal, version) ? stale : '';
  const showPosition = !readOnly && (blocked === stale || !version || error === stale);
  const lookupOnly = !!pending && (!!blocked || error === stale);
  const saving = busy && !!pending && !!preview && !error;
  const week = facts.stage && stageWeek(facts.stage.startsOn, facts.today);
  const conflict = !pending && (preview ? changed(facts, preview.request, preview.today) :
    (current?.version ?? 0) !== goal.version || (current && current.positioningVersionId !== goal.positioningVersionId) ? '目标已变化，请关闭后重新打开。' : '');
  // A focus refresh or navigation may invalidate the open editor during the preflight reads.
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const canSend = useRef(false);
  useLayoutEffect(() => {
    canSend.current = !blocked && !conflict;
    return () => { canSend.current = false; };
  }, [blocked, conflict]);
  const invalid = !command && total && total !== String(sum(goal.weeks)) && candidate.error;

  const check = async () => {
    if (running.current || (!lookupOnly && blocked) || conflict) return;
    running.current = true;
    setBusy(true);
    setError('');
    let submitted = !!pending;
    try {
      const request = command ?? goalsAcceptInput.parse({ ...candidate.input, requestId: crypto.randomUUID() });
      if (pending && facts.stage) {
        const page = await utils.client.growth.stageReceipts.query(receiptQuery(facts.stage.id, pending, facts.bindings));
        if (!mounted.current) return;
        if (page.stage.id !== facts.stage.id) return setError(uncertain);
        const result = outcome(page, pending);
        if (finishReceipt(pending, result, finish, utils)) return;
        if (result || page.stage.revision !== pending.stage.expectedRevision) {
          void utils.growth.summary.invalidate({ businessId });
          return setError(uncertain);
        }
        if (lookupOnly || !canSend.current) return setError(uncertain);
      }
      const [latest, businesses, member] = await Promise.all([
        utils.client.growth.summary.query({ businessId }),
        utils.client.opc.businesses.query(),
        utils.client.user.getEntitlements.query(),
      ]);
      if (!canSend.current) return;
      if (latest.businessId !== businessId) return setError(unavailable);
      if (!latest.stage || latest.stage.id !== facts.stage?.id || !sameStage(latest.stage, request) ||
          firstOpenWeek(latest.stage.startsOn, latest.today) > 4 || (pending && resolution(latest, pending))) {
        utils.growth.summary.setData({ businessId }, latest);
        return;
      }
      const brand = businesses.find(row => row.businessId === businessId && !row.isArchived);
      if (!['pro', 'gold'].includes(member.level)) {
        void utils.user.getEntitlements.invalidate();
        return setError(expired);
      }
      if (!brand?.drafts.length || brand.currentSourceVersionId !== goal.positioningVersionId) {
        utils.opc.businesses.setData(undefined, businesses);
        return setError(stale);
      }
      const difference = changed(latest, request, preview?.today ?? facts.today);
      if (!goal.positioningVersionId || needsReconfirmation(latest, goal, goal.positioningVersionId) ||
          (pending && goal.version > 0 && latest.stage?.number === request.stage.number &&
            latest.goals.find(row => row.platform === goal.platform)?.positioningVersionId !== goal.positioningVersionId))
        return setError(stale);
      if (difference && !pending) {
        utils.growth.summary.setData({ businessId }, latest);
        setPreview(null);
        return setError(difference);
      }
      if (!command) {
        setPreview({ request, today: latest.today });
        title.current?.focus();
        return;
      }
      if (!pending) lock(request);
      submitted = true;
      try {
        await save.mutateAsync(request);
      } catch (cause) {
        if (!mounted.current) return;
        setPreview(null);
        const code = cause instanceof Error ? cause.message : '';
        if (/^GROWTH_(VERSION_CONFLICT|PAST_WEEK_CHANGED|STAGE_ENDED|STAGE_OVERLAP|REQUEST_REUSED|GOAL_INVALID|INPUT_INVALID|GOAL_BELOW_PAST)$/.test(code)) {
          finish(request, '这次调整未保存。请核对最新阶段和目标，再重新预览。');
          void utils.growth.summary.invalidate({ businessId });
          return;
        }
        if (/^GROWTH_(OFF|MEMBERSHIP_REQUIRED|POSITIONING_REQUIRED|NOT_FOUND)$/.test(code)) {
          void utils.opc.businesses.invalidate();
          void utils.user.getEntitlements.invalidate();
          if (code === 'GROWTH_POSITIONING_REQUIRED') {
            if (!pending) return finish(request, stale);
            return setError(stale);
          }
          if (!pending) return finish(request, unavailable);
          return setError(unavailable);
        }
        setError(uncertain);
        const result = await utils.client.growth.summary.query({ businessId });
        if (canSend.current && result.businessId === businessId) utils.growth.summary.setData({ businessId }, result);
        return;
      }
      if (!mounted.current) return;
      finish(request, name(goal) + (pending ? ' 原调整已确认，以最新目标为准。' : ' 目标已保存。'));
      void utils.growth.summary.invalidate({ businessId });
    } catch {
      setError(submitted ? uncertain : '暂时无法核对最新目标，请稍后重新预览。');
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return <Dialog open onOpenChange={open => { if (!open && !running.current) close(); }}>
    <DialogContent tone="light" className="max-h-[90dvh] overflow-y-auto" onCloseAutoFocus={restoreFocus} aria-busy={busy}>
      <DialogTitle ref={title} tabIndex={-1} className="pr-7">
        {pending && !saving ? '核对' : preview ? '预览' : adding ? '设置' : '调整'} {name(goal)} 目标
      </DialogTitle>
      <DialogDescription>只调整 {name(goal)} 本阶段的{unit}目标，其他平台、计划和作品保持不变。</DialogDescription>
      {!next ? <label className="grid gap-2 text-sm">四周{unit}总目标（次）
        <input className="rounded-lg border px-3 py-2 text-base" inputMode="numeric" value={total}
          disabled={busy || !!blocked || !!conflict} onChange={e => { setTotal(e.target.value); setError(''); }} />
        {!conflict && <span className="text-neutral-600">{adding
          ? '从当前周开始分配，已结束的周不补目标。总数按十位取整。'
          : '当前 ' + formatGoal(sum(goal.weeks)) + ' 次。新目标按十位取整，已结束的周保持不变。'}</span>}
      </label> : <>
        <p className="text-lg font-semibold tabular-nums">{(!pending || saving) && formatGoal(sum(goal.weeks)) + ' → '}{formatGoal(sum(next))} 次{unit}</p>
        <ol className="divide-y rounded-xl bg-neutral-50 px-4 text-sm tabular-nums">
          {next.map((value, i) => <li key={i} className="flex items-center justify-between gap-2 py-3">
            <span>第 {i + 1} 周{!pending && week === i + 1 && ' · 本周'}</span>
            <span>{(!pending || saving) && (value === goal.weeks[i] ? '不变 · ' : formatGoal(goal.weeks[i]) + ' → ')}
              <strong>{formatGoal(value)}</strong></span>
          </li>)}
        </ol>
        {!pending && <p className="text-sm text-neutral-600">还未保存。{adding
          ? '目标在剩余周内平均分配，已结束的周保持为零。'
          : '剩余目标按各周原有占比分配，最后一周补齐差额。'}</p>}
      </>}
      {!saving && (blocked || conflict || error || invalid || pending) && <p role="alert" className="text-sm text-amber-900">
        {busy ? '正在核对这次调整…' : (pending && error) || blocked || conflict || error || invalid || uncertain}
      </p>}
      <div className={actions.actions}>
        {!pending && preview && <button className={actions.secondary} disabled={busy}
          onClick={() => { setPreview(null); setError(''); }}>返回修改</button>}
        <button className={actions.secondary} disabled={busy} onClick={close}>{pending ? '稍后核对' : '先不改'}</button>
        {showPosition && <button className={actions.primary} disabled={busy} onClick={positioning}>回定位画布重新确认</button>}
        <button className={showPosition ? actions.secondary : actions.primary}
          disabled={busy || (!lookupOnly && (showPosition || !!blocked || !!conflict || (!command && !candidate.input)))}
          onClick={() => void check()}>
          {saving ? '正在保存…' : busy ? '正在核对…' : lookupOnly ? '只查回执' : pending ? '再次核对' : preview ? '确认调整' : '预览调整'}
        </button>
      </div>
    </DialogContent>
  </Dialog>;
}
