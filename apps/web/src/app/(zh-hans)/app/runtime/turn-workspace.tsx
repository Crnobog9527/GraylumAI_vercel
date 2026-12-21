/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import { UNANSWERED_NOTE, unansweredByPlace } from './unanswered-turns';
import { TurnStepList } from '@/components/chat-display/turn-step-list';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { ChatInlineNotice, ChatNoticeList } from '@/components/chat/ChatInlineNotice';
import { AgentWorkStatus } from '@/components/chat-display/agent-work-status';
import {
  RuntimeEmptyState, RuntimeLoadingState, RuntimeHeader, RuntimePendingMessage, RuntimeReply, RuntimeTurnView,
} from '@/components/chat-display/runtime-messages';
import { followTranscript, transcriptSignature } from '@/components/chat/chat-scroll';
import { useBalanceCut } from '@/hooks/use-balance-cut';
import { offer } from '@/components/opc/chat-intent';
import { PlanChatDialog } from '@/components/opc/plan-chat-dialog';
import { WorkComposer } from '@/components/opc/work-composer';
import { ImageDropHint, useChatImages, useImageDrop } from '@/components/opc/composer-image';
import { forgetHandoffImages, HANDOFF_IMAGES_KEY, readHandoffImages } from '@/lib/chat-image-handoff';
import { WorkspaceFrame } from '@/components/opc/workspace-frame';
import { SaveReplyButton, SessionResultsPanel } from '@/components/opc/session-results';
import { offersSave } from '@/lib/session-results';
import { useChatPhotos } from '@/lib/use-chat-photos';
import composerStyles from '@/components/opc/work-composer.module.css';
import { trpc } from '@/trpc/client';
import { RUNTIME_CHOICES_STALE_MS } from '@/lib/runtime-choices';
import { CompareHost } from '@/components/fusion-compare/ComparePicker';
import { CompareThread, placeCompareCards, useCompareThread } from '@/components/fusion-compare/CompareThread';
import {
  clearForSend, forgetPending, markPendingRestored, openingDraftWithReferences, readPending, rememberPending,
  requestIdFor, saveDraftReferences,
} from './send-input';
import {
  COMPOSER_REFERENCES_ENABLED, referenceRequest, referencesNamedIn, type LibraryReference,
} from '@/components/opc/composer-references';
import { existingPositioning, positioningRequiredNotice } from './positioning-required';
import { useProfileBusinesses } from '@/components/opc/profile-archive/profile-archive-api';
import { POSITIONING_REQUIRED_NOTICE } from './gate-notices';
import { TURN_CONTINUE, TURN_PAUSED_NOTICE } from './turn-notices';
import { workRowsOf } from './turn-work-rows';
import { useStoredSendCleanup } from './use-stored-send-cleanup';
import { useTurnChat, visibleChatText, withCompletedReply } from './use-turn-chat';
import { firstSendDone, markerMatches, useFirstSendWatch } from './first-send-watch';
import workStyles from './runtime-work.module.css';
import { READ_RETRY } from '@/trpc/read-retry';
import { QueryNotice } from '@/components/opc/query-notice';
import { MinutesButton, SessionMinutesPanel, useSessionMinutes } from '@/components/opc/session-minutes';
import { asksForMinutes } from '@/lib/session-minutes';

const HANDOFF_LOST = '首页附的图片没能带进对话，这条消息还没有发送：请重新添加图片后再发送。';

/*
 * CORE-PATH-V2 V2-10: the free conversation on the turn path (core_path_v2.enabled). Each user message and the reply saved with it
 * (session_messages) is one turn of the transcript. A conversation with old-path history never gets here (page.tsx). An ordinary conversation has no
 * stop: a turn runs to its close (Owner 10-28).
 */
export function TurnWorkspace({ sessionId, accountName, accountId }: { sessionId: string; accountName?: string; accountId?: string }) {
  const utils = trpc.useUtils();
  // A failed read asks again twice; if it still fails the page says so (below), so the save button never just goes missing.
  const results = trpc.opc.sessionResults.useQuery({ sessionId }, READ_RETRY);
  // The conversation's compares: those of the turn path are read and adopted from turns (fusionCompare.turn*), those of the old
  // path as they were; both are listed. Cards follow the history (a saved message has no clock to place one by).
  const compare = useCompareThread(sessionId);
  const choices = trpc.runtime.choices.useQuery({ sessionId }, { staleTime: RUNTIME_CHOICES_STALE_MS });
  const chat = useTurnChat(sessionId, () => { void utils.credits.getBalance.invalidate(); void utils.opc.conversations.invalidate(); });
  const cut = useBalanceCut(chat.view);
  const [plan,setPlan]=useState('');
  const [input, setInput] = useState(''), [outgoing, setOutgoing] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(true), [reveal, setReveal] = useState(0);
  // CONTENT-CONVERSATION-2: "整理纪要", only when pressed; its panel shows once there are minutes (or one is being written).
  const minutes = useSessionMinutes(sessionId, () => { void utils.credits.getBalance.invalidate(); });
  const minutesShown = minutes.running || Boolean(minutes.notice) || minutes.items.some(item => item.available && item.body);
  const scrollArea = useRef<HTMLDivElement>(null), scrollState = useRef({ key: '', follow: true, signature: '' });
  const [skillId, setSkillId] = useState(''), [references, setReferences] = useState<LibraryReference[]>([]);
  const images = useChatImages(), drop = useImageDrop(images);
  const firstSent = useRef(false);
  // The start page's images for the first message (chat-image-handoff.ts): back in the box before the first send goes out. When they
  // cannot be read the message is not sent by itself: it stays in the box, with a note to add the images again.
  const [handoff, setHandoff] = useState<'reading' | 'ready' | 'lost'>('reading');
  const setImages = images.set, refuseImages = images.refuse;
  // Set once the message they belong to is stored (here or, after a reload, found in the history): a read still under way then puts
  // nothing back, and the box drops the ones it already put back (review on #2176).
  const handoffStored = useRef(false), handedIds = useRef<string[]>([]);
  useEffect(() => {
    let alive = true;
    handoffStored.current = false; handedIds.current = [];
    if (!sessionStorage.getItem(HANDOFF_IMAGES_KEY + sessionId)) { setHandoff('ready'); return; }
    setHandoff('reading');
    readHandoffImages(sessionId).then(kept => {
      if (!alive) return;
      if (handoffStored.current) { setHandoff('ready'); return; }
      handedIds.current = kept.map(image => image.id);
      if (kept.length) setImages(kept); else refuseImages(HANDOFF_LOST);
      setHandoff(kept.length ? 'ready' : 'lost');
    }, () => { if (!alive) return; refuseImages(HANDOFF_LOST); setHandoff('lost'); });
    return () => { alive = false; };
  }, [sessionId, setImages, refuseImages]);
  useEffect(() => {
    const draft = openingDraftWithReferences(localStorage, sessionId);
    setInput(draft.text); setSkillId(localStorage.getItem('opc-runtime-skill:' + sessionId) ?? '');
    setReferences(COMPOSER_REFERENCES_ENABLED ? referencesNamedIn(draft.text, draft.references) : []);
  }, [sessionId]);
  const updateReferences = (next: LibraryReference[]) => { setReferences(next); saveDraftReferences(localStorage, sessionId, next); };
  const chooseSkill = (id: string) => {
    setSkillId(id);
    if (id) localStorage.setItem('opc-runtime-skill:' + sessionId, id); else localStorage.removeItem('opc-runtime-skill:' + sessionId);
  };
  const update = (value: string) => { setInput(value); localStorage.setItem('opc-runtime-input:' + sessionId, value); };

  // A send the server stored (found by its request id after a reload) leaves the box again; the references the kept draft still names stay
  // (the same document may be named again after the put-back text); the rest go with it.
  // The first message stored with the start page's images: the browser's copy goes, and so do those put back in the box.
  function forgetHandoff(fromBox: boolean) {
    if (!sessionStorage.getItem(HANDOFF_IMAGES_KEY + sessionId)) return;
    handoffStored.current = true; sessionStorage.removeItem(HANDOFF_IMAGES_KEY + sessionId);
    void forgetHandoffImages(sessionId).catch(() => {});
    if (fromBox && handedIds.current.length)
      setImages(images.images.filter(image => !handedIds.current.includes(image.id)));
  }
  useStoredSendCleanup(sessionId, chat, input, (next, pending) => {
    forgetHandoff(true);
    setInput(next); localStorage.setItem('opc-runtime-input:' + sessionId, next);
    if (pending.references?.length) updateReferences(COMPOSER_REFERENCES_ENABLED ? referencesNamedIn(next, references) : []);
  });

  async function send(text = input) {
    // The start page's images are still being read: they go with the first message, so it waits for them (review on #2176).
    if (!text.trim() || chat.busy || images.busy || handoff === 'reading') return;
    // An unconfirmed earlier send of the same text keeps its request id, so the server replays instead of charging twice.
    const url = new URL(location.href);
    const sent = COMPOSER_REFERENCES_ENABLED ? referencesNamedIn(text, references) : [];
    const requestId = requestIdFor(url.searchParams.get('request'), readPending(localStorage, sessionId), text, undefined, sent);
    url.searchParams.set('request', requestId); history.replaceState(null, '', url);
    rememberPending(localStorage, sessionId, { requestId, text, input: text, references: sent });
    setReferences([]);
    // The screenshots go with this message only; they come back to the box with the text when the message was not sent.
    const sentImages = images.images; images.set([]);
    const restore = clearForSend(setInput, text, saved => {
      localStorage.setItem('opc-runtime-input:' + sessionId, saved); markPendingRestored(localStorage, sessionId);
    });
    setOutgoing(text);
    firstSent.current = true; firstSendDone(sessionStorage, sessionId);
    const answer = await chat.send(text, requestId, { ...(skillId ? { moduleId: skillId } : {}),
      ...(sent.length ? { references: referenceRequest(sent) } : {}), ...(sentImages.length ? { images: sentImages.map(image => image.url) } : {}) });
    setOutgoing(null);
    if (answer === 'kept') { restore(); updateReferences(sent); images.restore(sentImages); }
    // The start page's images are forgotten only once a message is stored: a refused or unconfirmed one finds them again after a
    // reload (review on #2176).
    if (answer === 'done') forgetHandoff(false);
    if (answer !== 'unknown') {
      forgetPending(localStorage, sessionId);
      const done = new URL(location.href); done.searchParams.delete('request'); history.replaceState(null, '', done);
    }
  }
  // The marker records one explicit send on the start page, never mere navigation; consumed on this attempt.
  const initial = useRef(false);
  // Watch only: says in Sentry when a send from the start page was not asked for in time, and which conditions held (first-send-watch.ts).
  useFirstSendWatch(sessionId, firstSent, { hasInput: Boolean(input.trim()), hasView: Boolean(chat.view), notBusy: !chat.busy });
  useEffect(() => {
    if (initial.current || !input.trim() || !chat.view || chat.busy || handoff === 'reading') return;
    const marker = sessionStorage.getItem('opc-runtime-send:' + sessionId);
    if (!marker || new URL(location.href).searchParams.get('request') !== marker) return;
    initial.current = true; sessionStorage.removeItem('opc-runtime-send:' + sessionId);
    if (handoff === 'ready') void send();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, input, chat.view, chat.busy, handoff]);

  const chosenSkill = choices.data?.skills.find(skill => skill.moduleId === skillId);
  const compareSkill = { ready: Boolean(choices.data && (!skillId || chosenSkill)),
    skill: chosenSkill ? { kind: 'skill' as const, moduleId: chosenSkill.moduleId, revisionId: chosenSkill.revisionId } : undefined };
  const messages = withCompletedReply(chat.view?.messages ?? [], chat.completed);
  const liveText = visibleChatText(chat.live?.text ?? '', outgoing ?? '');
  const starting = !messages.length && (handoff === 'reading' || (handoff === 'ready' && Boolean(input.trim()) && !outgoing
    && typeof window !== 'undefined' && markerMatches(sessionStorage, sessionId, location.href)));
  const turns = messages.filter(m => m.role === 'assistant');
  // CONTENT-CONVERSATION-2 PR3b: the newest reply asked for the minutes (the user said so in the chat): start them once that reply
  // has closed, as the button would, with the request id of that turn (a reload or another tab finds it started).
  const lastAsked = turns.at(-1);
  const lastAskedSteps = lastAsked?.turnId != null ? chat.stepsByTurn.get(lastAsked.turnId) ?? lastAsked.steps ?? [] : [];
  const askedMinutes = lastAsked?.turnId != null && asksForMinutes(lastAskedSteps) ? lastAsked.turnId : null;
  useEffect(() => {
    if (askedMinutes !== null && !chat.busy && minutes.startFromChat(askedMinutes)) { setPanelOpen(true); setReveal(n => n + 1); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askedMinutes, chat.busy, minutes.startFromChat]);
  // FUSION-COMPARE: each compare card sits where it was asked (before its own turn's replies), the same before and after a refresh.
  const placedCards = placeCompareCards(compare.cards, turns);
  const asked = (turnId: number | null) => messages.find(m => m.role === 'user' && m.turnId === turnId)?.content ?? null;
  // VOICE-ABORT-FIX: a question whose round was voided (no saved reply) still shows, where it was asked.
  const unanswered = unansweredByPlace(messages);
  const unansweredAt = (place: number) => (unanswered.get(place) ?? []).map(message =>
    <RuntimeTurnView key={'unanswered-' + message.seq} userText={message.content}
      photos={message.turnId === null ? undefined : photosByTurn.get(message.turnId)}>
      <ChatInlineNotice tone="status">{UNANSWERED_NOTE}</ChatInlineNotice>
    </RuntimeTurnView>);
  const signature = transcriptSignature(messages.map(m => m.seq).join('|'), outgoing ? { text: outgoing } : null);
  useEffect(() => {
    const node = scrollArea.current;
    if (!node || signature === undefined) return;
    scrollState.current = followTranscript(node, scrollState.current, 'opc-runtime-scroll:' + sessionId,
      signature + (chat.live?.text.length ?? ''), () => null);
  }, [sessionId, signature, chat.live?.text.length]);

  const workRows = useMemo(() => workRowsOf(chat.view?.calls ?? []), [chat.view?.calls]);
  // Chat photos (Owner 2026-11-13): a message sent with images shows them; read again when a reply is added (its photos are kept).
  const photosByTurn = useChatPhotos(sessionId, messages.filter(m => m.role === 'user').map(m => m.content), turns.length);
  const paused = chat.paused && !chat.sending;
  // The guide card's first button depends on whether a positioning is already under way: read only once the card shows.
  const gated = chat.notice?.text === POSITIONING_REQUIRED_NOTICE;
  const profiles = useProfileBusinesses(gated);
  // The same read the profile list makes (shared cache): with the allowance used, the card does not offer to import another.
  const entitlements = trpc.user.getEntitlements.useQuery(undefined, { enabled: gated, retry: false, staleTime: 60_000 });
  const allowance = entitlements.isPending ? 'reading' as const : entitlements.data?.positioningProfileLimit ?? null;
  const notices = gated
    ? [positioningRequiredNotice('turn-positioning', undefined,
      existingPositioning(profiles.businesses, Boolean(profiles.error), allowance))]
    : chat.notice && !paused ? [{ id: 'turn-notice', tone: 'warning' as const, text: chat.notice.text }]
    : paused ? [{ id: 'turn-paused', tone: 'warning' as const, text: chat.notice?.text ?? TURN_PAUSED_NOTICE,
      actions: [{ label: TURN_CONTINUE, onClick: () => void chat.resume() }] }] : [];
  // A minutes turn holds the conversation too, but it writes no reply here: no pending reply for it.
  // A continuation sends no message of the user's: its reply is written right after the cut one.
  const pendingText = chat.completed ? null : (chat.sending ? outgoing : null) ??
    (chat.continuing || (chat.view?.activeTurn && chat.view.activeTurn.kind !== 'minutes' && !paused) ? '' : null);
  const cutNotice = chat.continuing ? null : cut.notice(chat.busy, turnId => void chat.continueCut(turnId, cut.refused));
  return <WorkspaceFrame area="chat" idleMenuReady={!!chat.view} revealRight={reveal} rightOpen={panelOpen}
    turnBusy={chat.creditsBusy}
    onToggleRight={() => setPanelOpen(open => !open)}
    right={results.data?.length || minutesShown ? <>
      <SessionMinutesPanel minutes={minutes} title="纪要"/>
      {results.data?.length ? <SessionResultsPanel sessionId={sessionId} items={results.data}/> : null}
    </> : undefined}>
    <main className={`${workStyles.conversation} relative flex h-full min-h-0 flex-col bg-[var(--bg-primary)] text-[var(--text-primary)]`}
      // PUBLISH-MONITOR B2: screenshots dropped anywhere on the conversation join the next message.
      {...drop.props}>
      <ImageDropHint show={drop.dragging}/>
      <RuntimeHeader title={accountName??"工作对话"} action={<MinutesButton minutes={minutes} label="整理纪要"
        disabled={chat.sending || Boolean(chat.view?.activeTurn && chat.view.activeTurn.kind !== 'minutes') || !chat.view?.messages.length}
        onStarted={() => { setPanelOpen(true); setReveal(n => n + 1); }}/>}/>
      <div ref={scrollArea} className={workStyles.scrollArea} aria-label="对话记录">
        {!messages.length && pendingText === null &&
          (chat.view && !starting ? <RuntimeEmptyState text="输入一条消息，发送后可刷新查看记录。"/> : <RuntimeLoadingState />)}
        <section className={workStyles.transcript}>
          {turns.map((reply, index) => { const steps = reply.turnId === null ? [] : chat.stepsByTurn.get(reply.turnId) ?? reply.steps ?? [];
            const cardsHere = placedCards.get(index);
            return <Fragment key={reply.turnId == null ? reply.seq : "turn-" + reply.turnId}>
            {unansweredAt(index)}
            {cardsHere && <CompareThread cards={cardsHere} names={compare.names} onQuote={update}
              onAdopted={() => { void compare.refresh(); void chat.reload(); }}/>}
            <RuntimeTurnView userText={asked(reply.turnId)}
              photos={reply.turnId === null ? undefined : photosByTurn.get(reply.turnId)}>
            {reply.turnId !== null && <TurnStepList steps={steps}/>}
            {reply.turnId !== null && <AgentWorkStatus items={workRows.get(reply.turnId) ?? []}/>}
            <RuntimeReply text={reply.content}/>
            {index===turns.length-1&&reply.turnId!==null&&offer(reply.content)?.kind==='plan'&&asked(reply.turnId)&&
              <button className="rounded-full border px-4 py-2 text-sm" disabled={chat.busy||!!input.trim()||!!images.images.length}
                onClick={()=>setPlan(asked(reply.turnId)??'')}>确认策划要求</button>}
            {cutNotice && reply.turnId === cut.turnId && <ChatNoticeList notices={[cutNotice]}/>}
            {results.data && reply.turnId !== null && offersSave(reply.content, steps) && <SaveReplyButton sessionId={sessionId}
              turnId={reply.turnId} reply={reply.content}
              savedItems={results.data.filter(item => item.sourceTurnId === reply.turnId)}
              skills={steps.flatMap(step => step.tool === 'load_skill' && step.label ? [step.label] : [])}
              onOpenResults={() => { setPanelOpen(true); setReveal(count => count + 1); }}/>}
          </RuntimeTurnView></Fragment>; })}
          {unansweredAt(turns.length)}
          {results.isError && <QueryNotice error={results.error} label="本对话成果夹" retry={() => results.refetch()}/>}
          {/* FUSION-COMPARE: the cards after every reply (the newest compare, or one whose turn is not listed yet). */}
          {placedCards.get(turns.length) && <CompareThread cards={placedCards.get(turns.length)!} names={compare.names} onQuote={update}
            onAdopted={() => { void compare.refresh(); void chat.reload(); }}/>}
          {pendingText !== null && <>
            {pendingText && <RuntimePendingMessage text={pendingText} sending={chat.sending} accepted={chat.accepted}/>}
            <RuntimeTurnView>
              <TurnStepList steps={chat.live?.steps ?? []} live hasText={Boolean(liveText.trim())}/>
              <AgentWorkStatus items={chat.live?.rows ?? []}/>
              {chat.live?.trimmed.map(line => <ChatInlineNotice key={line} tone="status">{line}</ChatInlineNotice>)}
              {liveText.trim() && <RuntimeReply text={liveText} streaming/>}
            </RuntimeTurnView>
          </>}
          <ChatNoticeList notices={notices}/>
          {chat.viewFailed && <ChatInlineNotice tone="warning">暂时读取不到对话记录，页面会继续重试。</ChatInlineNotice>}
        </section>
      </div>
      <footer className={`${composerStyles.zone} ${workStyles.composerZone}`}><div className={composerStyles.wrap}>
        <CompareHost sessionId={sessionId} question={input} disabled={chat.busy || !compareSkill.ready} skill={compareSkill.skill}
          blockedReason={COMPOSER_REFERENCES_ENABLED && referencesNamedIn(input, references).length
            ? '带 @ 引用资料的消息暂时不能多模型对比，请去掉引用后再试。'
            // Compare sends no image: with screenshots attached it would charge several models that never saw them.
            : images.images.length || images.busy ? '附了图片的消息暂时不能多模型对比，请移除图片后再试。' : undefined}
          onStarted={compareId => { update(''); compare.add(compareId); void compare.refresh(); }}
          onMaybeStarted={() => void compare.refresh()}/>
        {plan&&<PlanChatDialog context={{accountId,sessionId}} input={plan} close={()=>setPlan('')} clear={()=>setPlan('')}/>}
        <WorkComposer planning={{accountId,sessionId}}
          value={input} onChange={update} onSend={() => void send()} sendDisabled={chat.busy || handoff === 'reading'} sessionId={sessionId}
          skillId={skillId} onSkillChange={chooseSkill} referenceList={references} onReferencesChange={updateReferences}
          images={images}/>
      </div></footer>
    </main>
  </WorkspaceFrame>;
}
