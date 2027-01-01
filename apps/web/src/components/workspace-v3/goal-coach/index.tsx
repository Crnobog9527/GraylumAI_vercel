/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { Fragment, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, Feather } from 'lucide-react';
import { useBalanceCut } from '@/hooks/use-balance-cut';
import { ChatNoticeList } from '@/components/chat/ChatInlineNotice';
import { AgentWorkStatus } from '@/components/chat-display/agent-work-status';
import { TurnStepList } from '@/components/chat-display/turn-step-list';
import { workRowsOf } from '@/app/(zh-hans)/app/runtime/turn-work-rows';
import { visibleChatText } from '@/app/(zh-hans)/app/runtime/use-turn-chat';
import { TURN_CONTINUE, TURN_PAUSED_NOTICE } from '@/lib/turn-notices';
import { TOP_UP_HREF } from '@/lib/balance-cut';
import { PLATFORMS } from '../platforms';
import type { PlatformScope } from '../workspace-types';
import { useGoalChat, type Draft } from './use-goal-chat';
import s from '../../assistant-preview/panel.module.css';
import styles from './goal-coach.module.css';

type Props = { businessId: string; platform: PlatformScope };

function newDrafts(): Record<PlatformScope, Draft> {
  return {
    all: { text: '' }, youtube: { text: '' }, instagram: { text: '' }, x: { text: '' }, tiktok: { text: '' },
  };
}

export function GoalCoach(props: Props) {
  const [drafts, setDrafts] = useState(newDrafts);
  const [lost, setLost] = useState<PlatformScope>();
  useLayoutEffect(() => {
    for (const draft of Object.values(drafts)) draft.active = true;
    return () => {
      for (const draft of Object.values(drafts)) {
        draft.active = false;
        draft.attempt?.controller.abort();
      }
    };
  }, [drafts]);
  const revoke = useCallback(() => {
    // Discard all drafts on denial. A different scope must authorize from scratch.
    setDrafts(newDrafts());
    setLost(props.platform);
  }, [props.platform]);
  if (lost === props.platform) return null;
  if (lost) setLost(undefined);
  return <Thread key={props.platform} {...props} draft={drafts[props.platform]} revoke={revoke} />;
}

function Thread({ businessId, platform, draft, revoke }: Props & { draft: Draft; revoke: () => void }) {
  const goal = useMemo(() => ({ businessId, view: platform }), [businessId, platform]);
  const chat = useGoalChat(goal, draft, revoke);
  const { view, pending, text, write, busy, failed, ready, paging, paused, send, read } = chat;
  const cut = useBalanceCut(view);
  const blocked = busy || !ready || failed || paging;
  const messages = view?.messages;
  const receipt = useMemo(() => workRowsOf(view?.calls ?? []), [view?.calls]);
  const list = useRef<HTMLDivElement>(null);
  const anchor = useRef<number | null>(null);
  const live = pending && visibleChatText(pending.live.text, pending.question);
  const lastSeq = messages?.at(-1)?.seq;
  useLayoutEffect(() => {
    const el = list.current;
    if (!el || paging) return;
    if (anchor.current !== null) {
      el.scrollTop = el.scrollHeight - anchor.current;
      anchor.current = null;
    } else el.scrollTop = el.scrollHeight;
  }, [lastSeq, live, paging, chat.notice, failed, paused, pending?.requestId]);
  const cutNotice = cut.notice(blocked, turn => send({ kind: 'cut', turn }, cut.refused));
  function submit() {
    if (!blocked && !document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) send({ kind: 'question' });
  }
  return <aside className={s.panel + ' ' + styles.dock} data-goal-coach="" aria-label="目标教练">
    <header><Feather size={18} /><strong>AI 教练</strong><span>{platform === 'all' ? '全部平台' : PLATFORMS[platform].name}</span></header>
    <div className={s.log} ref={list} role="log" aria-label="目标对话" tabIndex={0} onScroll={event => {
      const el = event.currentTarget;
      if (!chat.older || failed || paging || pending || el.scrollTop > 1 || anchor.current !== null) return;
      anchor.current = el.scrollHeight - el.scrollTop;
      void read('older');
    }}>
      {messages?.map(m => <Fragment key={m.seq}>
        {m.role === 'assistant' && <>
          <TurnStepList steps={m.steps ?? []} />
          {m.turnId !== null && <AgentWorkStatus items={receipt.get(m.turnId) ?? []} />}
        </>}
        <p className={m.role === 'user' ? s.mine : undefined}>{m.content}</p>
        {m.role === 'assistant' && cutNotice && m.turnId === cut.turnId && <ChatNoticeList notices={[cutNotice]} />}
      </Fragment>)}
      {pending && <>
        {pending.question && <p className={s.mine}>{pending.question}</p>}
        <TurnStepList steps={pending.live.steps} live hasText={!!live} />
        <AgentWorkStatus items={pending.live.rows} />
        {pending.live.trimmed.map(line => <p key={line}>{line}</p>)}
        {live && <p>{live}</p>}
      </>}
      {!pending && paused && <div className={s.actions}>
        <p>{TURN_PAUSED_NOTICE}</p><a href={TOP_UP_HREF}>充值</a>
        <button disabled={failed || paging} onClick={() => send({ kind: 'resume', turn: view!.activeTurn!.turnId })}>{TURN_CONTINUE}</button>
      </div>}
      {!pending && busy && !paused && <p role="status">正在回复…</p>}
      {chat.notice && <p role="status">{chat.notice}</p>}
      {!ready && !failed && <p role="status">正在读取对话…</p>}
      {failed && <div role="alert" className={s.actions}>暂时读取不到对话记录，页面会继续重试。
        <button onClick={() => void read('open')}>重试</button></div>}
    </div>
    <div className={s.composer}>
      <textarea aria-label="给目标教练发消息" placeholder="问问教练…" rows={2} value={text} disabled={!!pending || (!ready && busy)}
        onChange={event => write(event.target.value)} onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (!event.repeat) submit();
          }
        }} />
      <footer><button aria-label="发送" disabled={blocked || !text.trim()} onClick={submit}><ArrowUp size={18} /></button></footer>
    </div>
  </aside>;
}
