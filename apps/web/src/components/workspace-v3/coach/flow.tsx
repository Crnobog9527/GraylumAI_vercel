/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useIsFetching, useIsMutating } from '@tanstack/react-query';
import { getMutationKey, getQueryKey } from '@trpc/react-query';
import { choiceForStep, readLatest, rememberLatest, type Choice, type Latest } from './choice';
import { trpc } from '@/trpc/client';
import { coachChoiceRetry, ResearchSessionBenchmarks, ResearchSessionPanel } from '@/components/research/research-session';
import { AUTO_CONTINUE_INPUT, storedUnfinishedRound, researchConfirmedInput,
  toSessionCards, type StoredCard } from '@/components/research/research-session-model';
import { fieldMeta } from '@/components/opc/capture-state';
import { shortfallChoiceInput } from '@/components/research/shortfall-card';
import { PositionCanvas } from '../position-start/canvas';
import { Composer, Dialogue, SendStatus } from './interview';
import { Notes, PauseWarning } from './notes';
import { CoachReport, GoalHandoff } from './report';
import { useInterview, type Session } from './use-interview';
import { review, type CoachIO, type Identity, type Draft } from './model';
import s from './coach.module.css';

type Props = { id: Identity; io: CoachIO; stepIds: string[]; minimum: number };

export function CoachFlow({ initial, ...props }: Props & { initial: string }) {
  const [step, select] = useState(initial);
  const [published, setPublished] = useState(false);
  if (published) return <GoalHandoff id={props.id} />;
  return <Phase published={() => setPublished(true)} key={step} {...props} step={step} select={select} />;
}

function Summary({ draft, step }: { draft: Draft; step: string }) {
  const info = draft.information[step]!;
  return <div className={s.panel}>{info.schema.map(f =>
    <p key={f.id}><b>{f.title}</b> · {info.values?.[f.id]?.value || '未填写'}
      {fieldMeta(info, f.id).suggestion && <small> · 待核对的新建议「{fieldMeta(info, f.id).suggestion?.value}」，请返回当前步骤处理。</small>}
    </p>)}</div>;
}

function Phase({ id, io, stepIds, step, minimum, select, published }: Props & { published: () => void; step: string; select: (step: string) => void }) {
  const index = stepIds.indexOf(step);
  const session = useInterview(id, io, step);
  const { data, done, busy, unsaved, blocked } = session;
  const next = stepIds[index + 1];
  const status = trpc.research.shortfall.useQuery({ sessionId: id.sessionId },
    { enabled: !!data && index > 0 && !done, staleTime: 0, ...coachChoiceRetry });
  const result = status.data;
  const enough = (result: typeof status.data) => result && (result.qualified >= minimum || (result.qualified > 0 && result.rounds >= 2
    && result.card?.choice === 'generate' && result.card.required >= minimum));
  const verified = index === 0 || (status.isFetchedAfterMount && !status.isError && !!enough(result));
  const settled = done && !busy && !unsaved && (!blocked || !!session.paused);
  // A pending turn belongs to its original step. Its storage key survives this remount.
  const moved = data && data.current !== step && !unsaved ? data.current : null;
  useEffect(() => {
    if (moved && !busy) select(moved);
    else if (settled && next) select(next);
  }, [moved, busy, settled, next, select]);
  if (session.published) return <GoalHandoff id={id} />;
  if (moved) return <p role="status">步骤已变化，正在打开当前步骤…</p>;
  if (!data) return <div className={s.panel} role="status">{session.problem || '正在核对访谈记录…'}
    {session.problem && <button type="button" onClick={session.sync}>重新读取</button>}</div>;
  const { draft } = data;
  const ready = done && !unsaved && !next && stepIds.every(id => draft.stepConfirmation[id]?.stepConfirmed && draft.snapshot.steps[id]?.valid);
  const past = stepIds.slice(0, ready ? 3 : index).map(key => <Summary key={key} step={key} draft={draft} />);
  if (ready) return <PositionCanvas interview="active" current={4} nodes={[...past, active =>
    session.paused ? <p role="status">步骤已确认，正在核对上次暂停的回复。请只查结果，核对后可生成报告。
      <button onClick={session.sync} disabled={!!busy}>只查结果</button></p> :
      <CoachReport key="report" id={id} draft={draft} step={step} active={active} published={published} />]} />;
  const current = index + 1;
  return <PositionCanvas current={current} interview="active" nodes={[...past,
    active => <div key={step}>
      {index > 0 && <p className={s.update} role="status">上一步已确认，笔记已保存。
        {!done && Object.keys(draft.information[step]?.values ?? {}).length > 0 && '本步笔记待复核，请对照前面确认的信息。'}</p>}
      {index > 0 && !done && <Corrections session={session} />}
      {index === 0 || done ? <Notes session={session} /> :
        <Research identity={id} verify={async () => {
          const fresh = await status.refetch();
          return fresh.isSuccess && !!enough(fresh.data);
        }} compact={index === 2} verified={verified} session={session} minimum={minimum} active={active} />}
    </div>]} coach={<Dialogue session={session} />}
    actions={active => active !== current ? null : done
      ? <div className={s.panel}>{unsaved ? <button onClick={() => session.modify()}>已复制修改，继续</button> :
        blocked ? <button onClick={session.sync}>只查结果</button> : '正在核对下一步…'}</div>
      : <Composer session={session} phase={current} needsEvidence={!verified} />} />;
}

function Corrections({ session }: { session: Session }) {
  const { draft, stepId } = session.data!;
  const disabled = session.notesDisabled || !!session.edit;
  return review(draft, stepId).corrections.map(({ key, field, original, update }) =>
    <section key={key + field.id} className={s.update}>
      <b>已确认的「{field.title}」有更正待核对</b>
      <p>原文 · {original}</p><p>新建议 · {update.value}</p>
      <p>采用后将回到这一步，后续笔记保留，需逐步重新确认。</p>
      <PauseWarning session={session} />
      <button disabled={disabled} onClick={() => session.resolve(field.id, update, 'ignore', key)}>保留原文</button>
      <button disabled={disabled} onClick={() => session.resolve(field.id, update, 'accept', key)}>采用更正，重新核对</button>
    </section>);
}

function ChoiceReadNotice({ saved, failed, reread }: { saved: boolean; failed: boolean; reread: () => void }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 400);
    return () => window.clearTimeout(timer);
  }, []);
  const prefix = saved ? '选择已保存，' : '';
  if (failed) return <div className={s.readNotice}>
    <p role="alert">{prefix}暂时没读到最新内容。重读不发送、不扣积分。</p>
    <button type="button" onClick={() => { setSlow(true); reread(); }}>重新读取</button>
  </div>;
  return slow ? <p role="status">{prefix}正在读取最新内容…</p> : null;
}

function Research({ identity, session, minimum, active, verified, compact, verify }: {
  identity: Identity; verify: () => Promise<boolean>;
  session: Session; minimum: number; active: boolean; verified: boolean; compact: boolean;
}) {
  const { draft, log } = session.data!;
  const input = { sessionId: draft.sessionId };
  const [rereading, setRereading] = useState(false);
  const status = trpc.research.shortfall.useQuery(input, { staleTime: 0, ...coachChoiceRetry });
  const round = trpc.research.unfinishedRound.useQuery(input, { staleTime: 0, retry: false });
  const cards = trpc.research.cards.useQuery(input, { staleTime: 0, ...coachChoiceRetry });
  const step = compact ? 3 : 2;
  const { actor, businessId, draftId, sessionId, roundId } = identity;
  const key = ['coach-choice', actor, businessId, draftId, sessionId, roundId].join(':');
  const [latest, setLatest] = useState<(Latest & { savedHere?: boolean; cardId?: string }) | null>(() => readLatest(key));
  const { clearCardFailure } = session;
  const remember = (id: string, cardId?: string) => {
    if (reveal.current === 'confirm') reveal.current = true;
    clearCardFailure();
    const record = { id, step } as const;
    setLatest({ ...record, savedHere: true, cardId });
    rememberLatest(key, record);
  };
  const utils = trpc.useUtils();
  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key !== key) return;
      clearCardFailure();
      setLatest(readLatest(key));
      void utils.research.cards.invalidate({ sessionId });
      void utils.research.shortfall.invalidate({ sessionId });
    };
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, [key, sessionId, utils, clearCardFailure]);
  const confirming = useIsMutating({ mutationKey: getMutationKey(trpc.research.confirmCard) });
  const choosing = useIsMutating({ mutationKey: getMutationKey(trpc.research.chooseShortfall) });
  const loading = useIsFetching({ queryKey: getQueryKey(trpc.research) });
  const result = status.isFetchedAfterMount && !status.isError ? status.data : undefined;
  const shortage = result?.card;
  const rows = toSessionCards((cards.data?.items ?? []) as StoredCard[]);
  const choices: Choice[] = rows.flatMap(({ confirmation }) =>
    confirmation ? [{ id: confirmation.confirmationId, kind: confirmation.kind, text: researchConfirmedInput(confirmation) }] : []);
  if (shortage?.choice && shortage.confirmationId) choices.push({
    kind: shortage.choice, id: shortage.confirmationId,
    text: shortfallChoiceInput(shortage.choice, shortage.chosenQualified ?? shortage.offeredQualified),
  });
  const offline = cards.isPaused || status.isPaused;
  const failed = cards.isError || status.isError || offline;
  const waiting = latest?.step === step && !log.choiceSent(latest.id) && !choices.some(c => c.id === latest.id);
  // Keep verified choices stable during background refreshes. A new receipt needs its own server data.
  const reading = rereading || failed || !cards.isFetchedAfterMount || !result || (waiting && (cards.isFetching || status.isFetching));
  const suggestion = !reading && result
    ? choiceForStep(choices, latest, step, result.qualified >= minimum, log.choiceSent, session.blocked) : undefined;
  const disabled = !active || session.disabled || !!session.edit;
  const table = <ResearchSessionBenchmarks {...input} handlesReadError disabled interactiveSources note="点击数字旁的编号可查看对应来源。未查到的数据不按零计算。" />;
  const continuation = round.isFetchedAfterMount && !round.isError && storedUnfinishedRound(round.data);
  const pending = active && session.atCard;
  const actionBox = useRef<HTMLDivElement>(null);
  const failure = active && session.sendFailure?.atCard && session.sendFailure.text;
  const reveal = useRef<boolean | 'confirm'>(!!pending);
  useEffect(() => {
    const cancel = () => { reveal.current = false; };
    const controller = new AbortController();
    const { signal } = controller;
    // A restored panel can move before its cards mount. A click can instead cause
    // native scroll anchoring as the conversation grows, so track input then.
    if (reveal.current) actionBox.current?.closest('main')?.addEventListener('scroll', cancel, { signal, once: true });
    for (const type of ['wheel', 'touchmove', 'keydown', 'pointerdown'])
      document.addEventListener(type, cancel, { signal, capture: true });
    return () => controller.abort();
  }, []);
  // After a reload the action can move from the fallback into its card as reads settle.
  useLayoutEffect(() => {
    if (reveal.current !== true || session.busy || confirming || choosing || rereading) return;
    if (pending ? loading && !offline : !failure && !failed && !suggestion) return;
    const box = actionBox.current;
    const pane = box?.closest('main');
    if (!box || !pane) return;
    const show = () => {
      if (reveal.current !== true) return;
      reveal.current = false;
      const target = box.querySelector('#coach-choice') ?? box;
      const rect = target.getBoundingClientRect();
      const bounds = pane.getBoundingClientRect();
      if (rect.top < bounds.top || rect.bottom > bounds.bottom)
        target.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    };
    if (!pending) return show();
    const timer = window.setTimeout(show, 100);
    return () => window.clearTimeout(timer);
  });
  const actions = <div key={latest?.id} ref={actionBox} data-coach-actions="" className={s.panel + ' ' + s.choiceActions}>
    {offline && <p role="status">网络已断开，联网后会自动重新读取，不会发送消息。</p>}
    {reading && !offline && <ChoiceReadNotice saved={!!latest?.savedHere && waiting}
      failed={failed && !rereading && !cards.isFetching && !status.isFetching}
      reread={async () => {
        reveal.current = true;
        setRereading(true);
        try { await Promise.all([cards.refetch(), status.refetch()]); }
        finally { setRereading(false); }
      }} />}
    {suggestion && <p>{suggestion.text}</p>}
    {suggestion && <button type="button" className={s.primary}
      disabled={disabled || !!choosing || !!confirming || suggestion.action === 'locked'} onClick={() => {
      const current = readLatest(key);
      if (current && (current.step !== step || current.id !== suggestion.id)) {
        setLatest(current);
        return;
      }
      session.send(suggestion.text, undefined, 'ask', suggestion.id);
    }}>将选择发给教练 · 消耗积分</button>}
    {continuation && <button type="button" disabled={disabled || round.isFetching || reading}
      onClick={() => session.send(AUTO_CONTINUE_INPUT, undefined, 'search')}>继续搜索对标账号 · 消耗积分</button>}
    {failure && <p className={s.status} role="alert">{failure}</p>}
    {pending && <SendStatus session={session} retryDisabled={reading} />}
  </div>;
  const target = rows.find(({ card, confirmation }) => latest?.cardId === card.cardId
    || (!!confirmation && confirmation.confirmationId === (latest?.id ?? suggestion?.id)));
  return <>
    <section id="coach-sources" className={s.research} aria-label="对标来源" onClickCapture={event => {
      if (!(event.target instanceof Element)) return;
      if (event.target.closest('[data-coach-actions] button')) reveal.current = true;
      else if (event.target.closest('[data-selection-card] button')) reveal.current = 'confirm';
    }}>
      <h3>平台对标</h3>
      <p>贴账号主页链接，或告诉教练想参考哪个方向。发送可能查询公开资料并消耗积分。只按查到的记录计数。</p>
      {result && <p role="status">已核实 {result.qualified} 个合格账号，报告需要 {minimum} 个。有效查询 {result.rounds} 轮。
        {!verified && '请补充对标或核对下方选择，之后再确认本步。'}</p>}
      <ResearchSessionPanel {...input} tablePlaced handlesReadError disabled={disabled || failed || rereading} settledTurns={log.messages.length}
        afterCard={target ? { id: target.card.cardId, content: actions } : undefined}
        onShortfallStored={remember} onSend={(_, __, id, cardId) => { if (id) remember(id, cardId); }} />
      {!target && actions}
      {compact && verified
        ? <details><summary>回看对标数据与来源</summary>{table}</details>
        : table}
    </section>
    <Notes session={session} confirmBlocked={!verified || !active} verify={verify} />
  </>;
}
