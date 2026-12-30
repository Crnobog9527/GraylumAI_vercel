/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useEffect, useRef, useState } from 'react';
import { CONTINUE_AFTER_TOPUP, TOP_UP_HREF } from '@/lib/balance-cut';
import { PositionCanvas } from '../position-start/canvas';
import { QuestionCardView } from '@/components/opc/question-card';
import { review, type CoachIO, type Identity, type Target } from './model';
import { useInterview, type Session } from './use-interview';
import { Notes } from './notes';
import s from './coach.module.css';

export function CoachStart({ actor, io, created }: {
  actor: string; io: CoachIO; created: (target: Target) => Promise<void>;
}) {
  const lock = useRef(false);
  const [status, update] = useState('');
  async function begin() {
    if (lock.current) return;
    lock.current = true;
    update('正在建立…');
    const key = 'coach:start:' + actor;
    try {
      const prior = sessionStorage.getItem(key);
      const gate = await io.access();
      if (!gate || gate.actor !== actor || gate.bound) {
        update(prior ? '请先回到账号列表核对已建立的草稿。' : '当前账号暂不能新建访谈，请检查已有定位和使用权限。');
        return;
      }
      const requestId = prior || crypto.randomUUID();
      sessionStorage.setItem(key, requestId);
      const { draftId, businessId } = await io.start({ registration: gate.registration, requestId, mode: 'mentor', businessId: null });
      await created({ draftId, businessId });
      sessionStorage.removeItem(key);
      update('');
    } catch { update('未确认建稿结果。重试会先核对原请求。'); }
    finally { lock.current = false; }
  }
  return <PositionCanvas current={1} nodes={[<div className={s.panel} key="start">
    <p>边聊边记下目标、人群和能投入的时间。笔记可以自己改。</p>
    <button type="button" className={s.primary} disabled={status === '正在建立…'} onClick={begin}>
      建立访谈草稿 · 不扣积分</button>
    <p role="status">{status}</p>
  </div>]} coach={<p>建好草稿后，点「开始对话」再聊。开场和每次回复会消耗积分。</p>} />;
}

export function Interview({ id, io }: { id: Identity; io: CoachIO }) {
  const session = useInterview(id, io);
  if (!session.data) return <div className={s.panel} role="status">{session.problem || '正在核对访谈记录…'}
    {session.problem && <button type="button" onClick={session.sync}>重新读取</button>}</div>;
  return <PositionCanvas current={1} interview={session.done ? "confirmed" : "active"} nodes={[<Notes key="notes" session={session} />]}
    coach={<Dialogue session={session} />} actions={<Composer session={session} />} />;
}

export function Dialogue({ session }: { session: Session }) {
  const { data, live, send, edit, disabled, done } = session;
  const { log, draft, stepId } = data!;
  const { card, messages } = log;
  const scroll = useRef<HTMLDivElement>(null);
  const { ready } = review(draft, stepId);
  useEffect(() => {
    const box = scroll.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [messages.length, live]);
  return <div className={s.dialog}>
    <div id="coach-dialogue" className={s.log} role="log" aria-label="访谈记录" ref={scroll} tabIndex={0}>
      {!messages.length && !live && !session.openFailed && <p>{session.data?.draft.snapshot.workflow?.steps.find(s => s.id === stepId)?.dependsOn?.length
        ? '接着前面的笔记聊。点击下方按钮开始，回看和修改笔记不会发起新对话。'
        : '从你做账号最想解决的事聊起。随时可以在笔记里纠正我。'}</p>}
      {messages.map(m => <div key={m.seq} className={s.exchange}>
        {m.text && <p className={s.mine}>{m.text}</p>}
        <p>{m.seq === card?.sourceSeq && !done && !ready && m.message.endsWith(card.value.question)
          ? m.message.slice(0, -card.value.question.length) : m.message}</p>
      </div>)}
      {!live && session.sendFailure?.preview && <div className={s.exchange}>
        <p>{session.sendFailure.preview}</p><small>上次回复预览，未保存到对话。</small>
      </div>}
      {live && <div className={s.exchange}>
        {live.text && <p className={s.mine}>{live.text}</p>}
        {live.reply && <p>{live.reply}</p>}
        <small>本轮尚未确认保存</small>
      </div>}
      {card && !live && !done && !ready && <div key={card.sourceSeq}>
        <small>点选即发送，会消耗积分。选「其他」可自己写。</small>
        <QuestionCardView card={card.value} disabled={disabled || !!edit}
          onAnswer={(text, index) => send(text, index)} onOther={() => document.getElementById('coach-reply')?.focus()} />
      </div>}
    </div>
  </div>;
}

export function SendStatus({ session, retryDisabled = false }: { session: Session; retryDisabled?: boolean }) {
  const { live, busy, blocked, sync } = session;
  const problem = session.edit ? '' : session.problem;
  const retryChoice = session.retryable === 'choice';
  const { atCard, paused, changed } = session;
  if (paused) return <div role="status" id={atCard ? 'coach-choice' : undefined} className={s.status}>
    <p>积分不足，{paused.coachPause?.notes ? '教练已回复，整理笔记时暂停。' : '本轮回复中途暂停。'}
      {!paused.coachPause ? '暂时读不到暂停记录，请点「只查结果」。'
        : changed ? '笔记或步骤已变化，不能继续原回复。' : '继续时已完成的部分不会重复扣费。'}
      {changed ? '请只查结果，核对结束后可继续。' : '暂停满 24 小时仍未继续，系统回收后本轮实扣 0 积分。'}</p>
    {(busy || problem) && <p>{busy || problem}</p>}
    <div className={s.links}>
      {paused.coachPause && !changed && <>
        <a href={TOP_UP_HREF} target="_blank" rel="noopener noreferrer">去充值</a>
        <button type="button" className={s.primary} onClick={session.resume} disabled={session.notesDisabled || !!session.edit}>
          {CONTINUE_AFTER_TOPUP}</button>
      </>}
      <button type="button" onClick={sync} disabled={!!busy}>只查结果</button>
    </div>
  </div>;
  return (
    <div id={atCard ? 'coach-choice' : undefined} role="status" className={retryChoice ? s.status + ' ' + s.row : s.status}>
      {blocked ? problem : live?.phase || busy || problem || (!session.sendFailure?.atCard && session.sendFailure?.text)}
      {session.retryable && <button type="button" className={retryChoice ? s.primary : undefined} onClick={session.retry} disabled={!!busy || retryDisabled}>
        {retryChoice ? '用原选择' : atCard ? '继续搜索，' : '用原话'}重试同一请求 · 消耗积分</button>}
      {blocked && <button type="button" onClick={sync} disabled={!!busy}>只查结果</button>}
    </div>
  );
}

export function Composer({ session, phase = 1, needsEvidence }: { session: Session; phase?: number; needsEvidence?: boolean }) {
  const { done, edit, data, text, write, disabled, live, blocked, open, send } = session;
  const started = session.openFailed || data!.log.messages.length > 0 || !!live || blocked;
  const frozen = disabled || !!edit;
  const ready = !done && !frozen && review(data!.draft, data!.stepId).ready;
  const panel = useRef<HTMLDivElement>(null);
  const reveal = useRef(true);
  useEffect(() => {
    const controller = new AbortController();
    for (const type of ['wheel', 'touchmove', 'keydown', 'pointerdown'])
      document.addEventListener(type, () => { reveal.current = false; }, { signal: controller.signal, capture: true });
    return () => controller.abort();
  }, []);
  const pausedId = session.paused?.turnId;
  useEffect(() => {
    if (!pausedId || session.atCard || !reveal.current) return;
    const timer = setTimeout(() => {
      if (reveal.current) panel.current?.querySelector('[role=status]')?.scrollIntoView({ block: 'nearest' });
      reveal.current = false;
    }, 100);
    return () => clearTimeout(timer);
  }, [pausedId, session.atCard]);
  return <div className={s.panel} ref={panel} onClickCapture={e => {
    if (e.target instanceof Element && e.target.closest('button')) reveal.current = true;
  }}>
    {session.atCard ? <a href="#coach-choice">{pausedId ? '本轮暂停，去卡片继续' : '发送结果还在核对，去卡片查看进度'}</a> : <SendStatus session={session} />}
    {done ? <p>第一步已确认。访谈停在这里，不会继续查询或扣积分。</p>
      : !started ? <button type="button" className={s.primary} disabled={frozen} onClick={open}>{phase === 1 ? '开始对话'
        : phase === 2 ? '开始诊断与对标' : '讨论定位与执行方案'} · 消耗积分</button>
      : <>
        {session.gateReason && !data!.log.messages.length && !session.sendFailure && !live && <p role="status">{session.gateReason}</p>}
        {session.openFailed === '1' && !data!.log.messages.length && !session.sendFailure && !live && <p>开场未完成。请直接输入第一句话。</p>}
        {ready && needsEvidence && <a href="#coach-sources">还要核对对标来源，去查看</a>}
        {ready && !needsEvidence && <div role="status" className={s.update}>{phase === 1 ? '七项' : '本步资料'}已齐，请核对笔记。
          <a href="#coach-confirm">{session.canConfirm ? '去核对并确认' : '查看笔记 · 暂不能确认'}</a>
        </div>}
        <textarea id="coach-reply" value={text} rows={3} maxLength={8000} aria-label="给教练的回复"
          placeholder="说说你的想法，也可以纠正教练" onChange={event => write(event.target.value)} />
        {text.length > 8000 && <small>保留了两段输入，请分开发送，每次最多 8000 字。</small>}
        <div className={s.row}>
          <a href="#coach-notes">{edit ? '回笔记完成修改' : '查看笔记'}</a>
          <button type="button" className={s.primary} disabled={frozen || !text.trim() || text.length > 8000} onClick={() => send(text)}>
            发送 · 消耗积分</button>
        </div>
      </>}
  </div>;
}
