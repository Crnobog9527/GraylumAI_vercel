/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useEffect, useState } from 'react';
import { trpc } from '@/trpc/client';
import { ResearchSessionBenchmarks, ResearchSessionPanel } from '@/components/research/research-session';
import { AUTO_CONTINUE_INPUT, storedUnfinishedRound, researchConfirmedInput,
  toSessionCards, type StoredCard } from '@/components/research/research-session-model';
import { fieldMeta } from '@/components/opc/capture-state';
import { shortfallChoiceInput } from '@/components/research/shortfall-card';
import { PositionCanvas } from '../position-start/canvas';
import { Composer, Dialogue, SendStatus } from './interview';
import { Notes } from './notes';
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
  const session = useInterview(id, io, step);
  const { data, done, busy, unsaved, blocked } = session;
  const index = stepIds.indexOf(step);
  const next = stepIds[index + 1];
  const status = trpc.research.shortfall.useQuery({ sessionId: id.sessionId },
    { enabled: !!data && index > 0 && !done, staleTime: 0, retry: false });
  const result = status.data;
  const enough = (result: typeof status.data) => result && (result.qualified >= minimum || (result.qualified > 0 && result.rounds >= 2
    && result.card?.choice === 'generate' && result.card.required >= minimum));
  const verified = index === 0 || (status.isFetchedAfterMount && !status.isError && !!enough(result));
  const settled = done && !busy && !unsaved && !blocked;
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
    <CoachReport key="report" id={id} draft={draft} step={step} active={active} published={published} />]} />;
  const current = index + 1;
  return <PositionCanvas current={current} interview="active" nodes={[...past,
    active => <div key={step}>
      {index > 0 && <p className={s.update} role="status">上一步已确认，笔记已保存。
        {!done && Object.keys(draft.information[step]?.values ?? {}).length > 0 && '本步笔记待复核，请对照前面确认的信息。'}</p>}
      {index > 0 && !done && <Corrections session={session} />}
      {index === 0 || done ? <Notes session={session} /> :
        <Research verify={async () => {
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
  const disabled = session.disabled || !!session.edit;
  return review(draft, stepId).corrections.map(({ key, field, original, update }) =>
    <section key={key + field.id} className={s.update}>
      <b>已确认的「{field.title}」有更正待核对</b>
      <p>原文 · {original}</p><p>新建议 · {update.value}</p>
      <p>采用后将回到这一步，后续笔记保留，需逐步重新确认。</p>
      <button disabled={disabled} onClick={() => session.resolve(field.id, update, 'ignore', key)}>保留原文</button>
      <button disabled={disabled} onClick={() => session.resolve(field.id, update, 'accept', key)}>采用更正，重新核对</button>
    </section>);
}

function Research({ session, minimum, active, verified, compact, verify }: {
  verify: () => Promise<boolean>;
  session: Session; minimum: number; active: boolean; verified: boolean; compact: boolean;
}) {
  const { draft, log } = session.data!;
  const input = { sessionId: draft.sessionId };
  const status = trpc.research.shortfall.useQuery(input, { staleTime: 0, retry: false });
  const round = trpc.research.unfinishedRound.useQuery(input, { staleTime: 0, retry: false });
  const cards = trpc.research.cards.useQuery(input, { staleTime: 0, retry: false });
  const last = toSessionCards((cards.data?.items ?? []) as StoredCard[]).at(-1)?.confirmation;
  const [selection, suggest] = useState<{ text: string; id: string }>();
  // Check the whole round, including successful retries from other tabs.
  // Do not offer a carried-over payment while the new step is still checking its evidence.
  const result = status.isFetchedAfterMount && !status.isError ? status.data : undefined;
  const shortage = result?.card;
  // Choosing existing samples satisfies the evidence gate before the separate paid message is sent.
  const resumed = shortage && shortage.choice && shortage.confirmationId && !log.choiceSent(shortage.confirmationId)
    && (shortage.choice === 'generate' ? !compact && result && result.qualified < minimum : !verified)
    ? { text: shortfallChoiceInput(shortage.choice, shortage.chosenQualified ?? shortage.offeredQualified), id: shortage.confirmationId }
    : undefined;
  const restored = cards.isFetchedAfterMount && !cards.isError && last
    ? { text: researchConfirmedInput(last), id: last.confirmationId } : undefined;
  // Never let the local click override the current shortfall count or revive a previous step's choice.
  const local = selection && selection.id !== shortage?.confirmationId ? selection : undefined;
  const choice = verified ? resumed : local ?? resumed ?? restored;
  const suggestion = result && choice && !log.choiceSent(choice.id) ? choice : undefined;
  const disabled = !active || session.disabled || !!session.edit;
  const table = <ResearchSessionBenchmarks {...input} disabled interactiveSources note="点击数字旁的编号可查看对应来源。未查到的数据不按零计算。" />;
  const continuation = round.isFetchedAfterMount && !round.isError && storedUnfinishedRound(round.data);
  return <>
    <section id="coach-sources" className={s.research} aria-label="对标来源">
      <h3>平台对标</h3>
      <p>贴账号主页链接，或告诉教练想参考哪个方向。发送可能查询公开资料并消耗积分。只按查到的记录计数。</p>
      {status.isError ? <p role="alert">暂时读不到对标记录。<button onClick={() => void status.refetch()}>重新核对</button></p>
        : result && <p role="status">已核实 {result.qualified} 个合格账号，报告需要 {minimum} 个。有效查询 {result.rounds} 轮。
          {!verified && '请补充对标或核对下方选择，之后再确认本步。'}</p>}
      <ResearchSessionPanel {...input} tablePlaced disabled={disabled} settledTurns={log.messages.length}
        onSend={(text, _, id) => { if (id) suggest({ text, id }); }} />
      {compact && verified
        ? <details><summary>回看对标数据与来源</summary>{table}</details>
        : table}
      <div className={s.panel}>
        {suggestion && <p>{suggestion.text}</p>}
        {suggestion && <button type="button" disabled={disabled} onClick={() => {
          session.send(suggestion.text, undefined, 'ask', suggestion.id); suggest(undefined);
        }}>将选择发给教练 · 消耗积分</button>}
        {active && session.blocked && session.live?.choice && <SendStatus session={session} />}
        {continuation && <button type="button" disabled={disabled || round.isFetching}
          onClick={() => session.send(AUTO_CONTINUE_INPUT, undefined, 'ask')}>继续搜索对标账号 · 消耗积分</button>}
      </div>
    </section>
    <Notes session={session} confirmBlocked={!verified || !active} verify={verify} />
  </>;
}
