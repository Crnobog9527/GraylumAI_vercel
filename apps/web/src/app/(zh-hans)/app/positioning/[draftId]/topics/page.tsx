'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { Button } from '@/components/ui/button'; import { WorkspaceSkeleton } from '@/components/opc/workspace-skeleton';
import { MessageMarkdown } from '@/components/chat/MessageMarkdown';
import { CHAT_ACTION, ChatNoticeList, ChatPendingStatus, type ChatNotice } from '@/components/chat/ChatInlineNotice';
import { followTranscript, transcriptSignature } from '@/components/chat/chat-scroll';
import { WorkComposer, useFreeConversation } from '@/components/opc/work-composer';
import { WorkspaceFrame } from '@/components/opc/workspace-frame';
import composerStyles from '@/components/opc/work-composer.module.css';
import topicStyles from './topic-candidates.module.css';
import { statusOf } from '@/trpc/read-retry';
import { ReadonlyDraftView, RouteDraftArchiveGate, retryUnlessMissing } from '../readonly-draft-view';
import { trpc } from '@/trpc/client';
import { opcPlan, opcHandoff, opcTopicTurn, opcTopicDraft, opcAdoptTopics } from '@repo/api/src/shared/opcRequests';
import { consentedForCandidate } from './adoption-consent';
import { lastReplyAdoptionNotice, parseAdoption, parseCandidate, type PlanItem } from './topic-candidate';
import { refuseTopic, turnRunningNotice, useTopicTurnPath } from './use-topic-turn-path';
import { useTopicOpening } from './use-topic-opening';
import { STALE_WORKSPACE_NOTICE, topicFailureMessage, topicReplyText, topicWorkspaceStale } from './topic-notices';
import { useTopicRestart } from './use-topic-restart';
import { StaleWorkspaceNotice } from './stale-workspace-notice';
import { PreviousChatNotes } from '@/components/opc/previous-chat-notes';
import { offer } from '@/components/opc/chat-intent';
import { WriteTopicDialog } from '@/components/opc/write-topic-dialog';
import { NewTopic } from './new-topic';
import { originalTopic, useTopicInput } from './topic-input'; import { useReleaseCompleted } from './topic-pending';
import { TURN_IMAGES_LOST, turnRequestBody, useTurnImages, withoutImages } from '@/components/opc/turn-images';
import { ImageDropHint } from '@/components/opc/composer-image'; import { TopicUserMessage } from './topic-user-message';
type ChatRequest = { draftId: string; requestId: string; input: string; images?: string[]; imageCount?: number };
type CandidateSnapshot = { body: PlanItem[]; requestId: string };
type SaveRequest = { draftId: string; requestId: string; expectedVersion: number; sourceVersionId: string; body: PlanItem[] };
const retryTopicRead=(count:number,error:unknown)=>statusOf(error)!==429 && retryUnlessMissing(count,error);
type AdoptRequest = { draftId: string; requestId: string; planId: string; accounts: Array<{ platform: string; account: string; expectedRevision: number | null }> };
type DraftRequest = SaveRequest & { executionId: string };
type AdoptTopicsRequest = SaveRequest & { sourceDraftVersionId?: string; accounts: AdoptRequest['accounts'] };
type Operation = { kind: 'chat'; request: ChatRequest; candidateAtSend?: CandidateSnapshot | null } | { kind: 'save'; request: SaveRequest } | { kind: 'adopt'; request: AdoptRequest } | { kind: 'draft'; request: DraftRequest } | { kind: 'adoptTopics'; request: AdoptTopicsRequest };
// Only transaction-level definite rejections release a request. Unknown replies
// and identity conflicts retain the whole original envelope, never just its ID.
const definiteRejections = new Set(['OPC_BUSINESS_CONFLICT', 'OPC_BUSINESS_DENIED', 'OPC_VERSION_CONFLICT', 'OPC_ACCOUNT_CONFLICT', 'OPC_ACCOUNTS_INVALID', 'OPC_PLAN_INVALID', 'OPC_DUPLICATE_ITEM', 'OPC_TOPIC_ALREADY_ADOPTED', 'OPC_SOURCE_DENIED', 'OPC_DENIED', 'OPC_TOPIC_SOURCE_REVOKED', 'OPC_TOPIC_UNBOUND', 'OPC_TOPIC_SKILL_MISSING']);

function TopicWorkspaceContent({ selected }: { selected?: string }) {
  const { draftId } = useParams<{ draftId: string }>();
  const profile=trpc.user.getUserProfile.useQuery();
  const [panelOpen,setPanelOpen]=useState(true), [infoOpen,setInfoOpen]=useState(false);
  const free=useFreeConversation();
  const [error, setError] = useState(''), [notice, setNotice] = useState('');
  // The user's message, shown at once until the server records its turn.
  const [outgoing, setOutgoing] = useState<{ text: string; executionId?: string; photos?: string[] } | null>(null);
  const [writing,setWriting]=useState<{input:string;id:string}|null>(null);
  const [pending, setPending] = useState<Operation | null>(null);
  const operationBusy = useRef(false);
  const [working, setWorking] = useState(false);
  const [candidate, setCandidate] = useState<{ body: PlanItem[]; requestId: string } | null>(null);
  const [adopted, setAdopted] = useState<
    Array<{ projectId: string; workItemId: string; sessionId: string; itemId: string }>
  >([]);
  const scrollArea=useRef<HTMLDivElement>(null), scrollState=useRef({key:'',follow:true,signature:''});
  const persistedExecution = useRef('');
  const adoptedExecution = useRef('');
  const read = trpc.opc.read.useQuery({ draftId }, { enabled: Boolean(draftId),
    retry: retryTopicRead, refetchOnWindowFocus: 'always' });
  // Read-only draft (conversation deleted): no topic workspace, conversation, polling or write starts.
  // Never switch a mounted conversation's pending edits or replies if the oldest session is deleted elsewhere.
  const [pinned, setPinned] = useState(selected);
  const workspace = trpc.opc.topicWorkspace.useQuery({ draftId, sessionId: pinned },
    { retry: retryTopicRead, enabled: Boolean(draftId && read.data && !read.data.conversationDeleted), refetchInterval: 30000 });
  const sessionId = read.data && !read.data.conversationDeleted && workspace.data?.bound ? workspace.data.sessionId : '';
  const queryUtils = trpc.useUtils();
  useEffect(() => {
    if (sessionId && pinned === undefined) {
      queryUtils.opc.topicWorkspace.setData({ draftId, sessionId }, workspace.data);
      setPinned(sessionId);
    }
  }, [draftId, sessionId, pinned, queryUtils, workspace.data]);
  const accountList = trpc.opc.list.useQuery();
  const sessions = accountList.data?.drafts?.find((d:{draftId:string}) => d.draftId === draftId)?.topicSessions;
  const inputKey=sessionId?'opc-topic-input:'+sessionId:'';
  const { input, updateInput, clearForSend, putBack, stored } = useTopicInput(inputKey,
    originalTopic(sessions, sessionId) ? draftId : undefined, selected === undefined ? draftId : undefined);
  const scrollKey=profile.data?.id&&sessionId?'opc-topic-scroll:'+profile.data.id+':'+sessionId:'';
  function rememberScroll(){const node=scrollArea.current;if(!node||!scrollKey||scrollState.current.key!==scrollKey)return;scrollState.current.follow=node.scrollHeight-node.clientHeight-node.scrollTop<80;try{sessionStorage.setItem(scrollKey,String(node.scrollTop));}catch{/* Optional presentation state. */}}
  const stale = topicWorkspaceStale(workspace.data?.sourceVersionId, read.data?.report?.id), turnPath = useTopicTurnPath(sessionId);
  const view = { data: turnPath.data, refetch: turnPath.refetch };
  const bind = trpc.opc.consentTopicWorkspace.useMutation();
  const savePlan = trpc.opc.savePlan.useMutation(), handoff = trpc.opc.handoff.useMutation();
  const saveDraft = trpc.opc.saveTopicDraft.useMutation(), adoptTopics = trpc.opc.adoptTopics.useMutation();
  const topicDraft = trpc.opc.topicDraft.useQuery({ draftId, sessionId }, { enabled: Boolean(draftId && sessionId) });
  const busy = working || bind.isPending || savePlan.isPending || handoff.isPending || saveDraft.isPending || adoptTopics.isPending;
  const storageKey = sessionId ? 'opc-topic-operation:' + sessionId : '';
  const candidateKey = sessionId ? 'opc-topic-candidate:' + sessionId : '';
  useEffect(() => {
    if (!storageKey) return;
    const restore = () => {
      try {
        const raw = localStorage.getItem(storageKey);
        const op = raw ? JSON.parse(raw) as Operation : null;
        if (op && op.request.draftId !== draftId) throw new Error('wrong draft');
        setPending(op);
        const saved = localStorage.getItem(candidateKey);
        setCandidate(saved ? JSON.parse(saved) : null);
      } catch { setError('本机恢复记录无法读取，已停止新请求，请保留记录。'); }
    };
    restore();
    window.addEventListener('storage', restore);
    return () => window.removeEventListener('storage', restore);
  }, [storageKey, candidateKey, draftId]);
  function editCandidate(value: typeof candidate) {
    // Persist before changing the UI: refresh/re-login must not discard edits.
    if (!candidateKey) return;
    try {
      if (value) localStorage.setItem(candidateKey, JSON.stringify(value));
      else localStorage.removeItem(candidateKey);
      setCandidate(value);
    } catch { setError('无法保存本机草稿，已停止修改。'); }
  }
  useEffect(() => {
    const body = topicDraft.data?.body as PlanItem[] | null | undefined;
    if (!body?.length) return;
    const requestId = topicDraft.data.draftVersionId ?? crypto.randomUUID();
    // Local corrections remain attached to the same server draft version.
    // A new Agent draft replaces them; a refresh of the same version does not.
    try {
      const local = candidateKey ? localStorage.getItem(candidateKey) : null;
      const edited = local ? JSON.parse(local) : null;
      if (edited?.requestId === requestId) setCandidate(edited);
      else {
        const next = { body, requestId };
        if (candidateKey) localStorage.setItem(candidateKey, JSON.stringify(next));
        setCandidate(next);
      }
    } catch { setError('本机候选修改无法读取，请保留记录。'); }

  }, [topicDraft.data?.draftVersionId, topicDraft.data?.body, candidateKey]);

  const plans = (read.data?.plans ?? []) as Array<{ version: number; topicSessionId?: string; body: PlanItem[] | null }>;
  // Plan revisions remain shared by the positioning. Only this conversation's adoptions belong in its panel.
  const nextVersion = plans.reduce((max, plan) => Math.max(max, plan.version), 0);
  const handoffItems = useMemo(() => {
    const rows = (read.data?.handoffs ?? []) as Array<{ topicSessionId?: string; result?: typeof adopted }>;
    const saved = rows.filter(row => row.topicSessionId === sessionId).flatMap(row => row.result ?? []);
    return [...new Map([...saved,...adopted].map(item => [item.itemId,item])).values()];
  }, [read.data?.handoffs, sessionId, adopted]);
  const adoptedItemIds = new Set(handoffItems.map(item => item.itemId));
  function topicLink(item:PlanItem){const saved=handoffItems.find((h:{itemId:string;sessionId:string})=>h.itemId===item.id);return saved?'/app/runtime?session='+saved.sessionId+'&continue=1':undefined;}
  /**
   * Account identities come from the owned account list, not from the draft
   * read: `opc.read` for one draft has no accounts projection, so reading them
   * from there silently produced a null expected revision for every existing
   * account. The list carries the authoritative current revision.
   */
  const accounts = (accountList.data?.accounts ?? []) as Array<{ platform: string; account: string; revision: number }>;
  const executions = view.data?.executions as Array<{ executionId: string; state: string; input: string | null; body: string | null;
    primaryBody: string | null; contentAvailable: boolean; unavailableReason?: string | null; turnId?: number }> | undefined;
  const topicImages = useTurnImages('topic', sessionId, executions?.map(e => e.input) ?? [], executions?.filter(e => e.state === 'completed').length);

  const scrollSignature=transcriptSignature(executions?.map(item=>[item.executionId,item.state,item.body,item.primaryBody].join(':')).join('|'),outgoing);
  useEffect(()=>{
    const node=scrollArea.current;if(!node||!scrollKey||scrollSignature===undefined)return;
    scrollState.current=followTranscript(node,scrollState.current,scrollKey,scrollSignature,()=>{
      try{return sessionStorage.getItem(scrollKey);}catch{return null; /* First entry uses the latest messages. */}
    });
  },[scrollKey,scrollSignature]);

  async function perform(proposed: Operation, fromBox = false) {
    const opensTurn = proposed.kind === 'chat' || proposed.kind === 'adoptTopics'; // A stale workspace opens none, retry included.
    if (!storageKey || operationBusy.current || (stale && opensTurn)) return;
    operationBusy.current = true;
    setWorking(true);
    setError(''); setNotice('');
    try {
      // The browser lock prevents two tabs from replacing an unknown operation.
      await navigator.locks.request(storageKey, async () => {
        const raw = localStorage.getItem(storageKey);
        let op: Operation = raw ? JSON.parse(raw) : proposed;
        if (op.request.draftId !== draftId) throw new Error('OPC_REQUEST_CONFLICT');
        if (raw && proposed.kind === 'chat' && proposed.request.requestId !== op.request.requestId) void topicImages.restore(proposed.request);
        const back = () => { if (op.kind === 'chat') { putBack(op.request.requestId, op.request.input); void topicImages.restore(op.request); } };
        if (op.kind === 'chat') { const found = await topicImages.resolve(op.request); // A reload: the images from this browser again.
          if (!found) { back(); localStorage.removeItem(storageKey); setPending(null); setError(TURN_IMAGES_LOST); return; } op = { ...op, request: found }; }
        let reached = false; const record = JSON.stringify(op.kind === 'chat' ? { ...op, request: withoutImages(op.request) } : op);
        // Use the exact server schemas before freezing or dispatching. Even an
        // invalid pre-upgrade pending record can be released without guessing
        // whether a transport failure committed a valid business operation.
        const valid = op.kind === 'chat' ? opcTopicTurn.safeParse(turnRequestBody(op.request))
          : op.kind === 'save' ? opcPlan.safeParse(op.request)
          : op.kind === 'adopt' ? opcHandoff.safeParse(op.request)
          : op.kind === 'draft' ? opcTopicDraft.safeParse(op.request)
          : op.kind === 'adoptTopics' ? opcAdoptTopics.safeParse(op.request) : null;
        if (!valid?.success) { if (raw) back(); // a new message is still in the box
          if (raw) {
            localStorage.setItem(storageKey + ':invalid:' + op.request.requestId, raw);
            localStorage.removeItem(storageKey);
            setPending(null);
          }
          setError(op.kind === 'chat'
            ? '消息须为 1–8000 字，请修改后重试。本次未发送。'
            : '候选格式不完整：标题须为 1–160 字，简报须为 1–2000 字，请核对账号、日期和内容后重试。本次未发送。');
          return;
        }
        localStorage.setItem(storageKey, record);
        setPending(op); if (fromBox && !raw && op.kind === 'chat') clearForSend(op.request.input);
        try {
          if (op.kind === 'chat') {
            setOutgoing({ text: op.request.input, photos: op.request.images });
            const id = op.request.requestId; reached = true; setOutgoing(old => old && { ...old, executionId: id });
            const told = await turnPath.send(op.request, op.candidateAtSend); if (told.notice) setError(told.notice);
            if (told.unknown) { setOutgoing(null); throw new Error('TURN_STREAM_LOST'); } // Kept: a repeat sends the same request.
            if (told.keepInput) { setOutgoing(null); back(); refuseTopic(localStorage, storageKey, op); setPending(null); return; }
            stored(id, op.request.input); topicImages.forget(id);
          } else if (op.kind === 'save') {
            const result = await savePlan.mutateAsync(op.request);
            editCandidate(null);
            setNotice('已保存为第 ' + result.version + ' 版候选。请核对该版本后明确采纳。');
          } else if (op.kind === 'adopt') {
            const result = await handoff.mutateAsync(op.request);
            await queryUtils.opc.library.invalidate();
            setAdopted(result as typeof adopted);
            setNotice('已采用所选内容并保存到资料库。');
          } else if (op.kind === 'draft') {
            const result = await saveDraft.mutateAsync({ ...op.request, sessionId });
            editCandidate({ body: result.body as PlanItem[], requestId: result.draftVersionId });
          } else {
            const result = await adoptTopics.mutateAsync({ ...op.request, sessionId });
            await queryUtils.opc.library.invalidate();
            setAdopted(result.items as typeof adopted);
            setNotice('已采用所选内容并保存到资料库。可从下方进入对应内容工作。');
          }
          localStorage.setItem(storageKey + ':completed:' + op.request.requestId, record);
          localStorage.removeItem(storageKey);
          setPending(null);
        } catch (cause) {
          setOutgoing(old => old?.executionId ? old : null); if (!reached) back(); // Not admitted: the text goes back.
          const message = cause instanceof Error ? cause.message : '';
          if (definiteRejections.has(message)) {
            localStorage.setItem(storageKey + ':rejected:' + op.request.requestId, record);
            localStorage.removeItem(storageKey);
            setPending(null);
            setError(message === 'OPC_VERSION_CONFLICT' && stale ? STALE_WORKSPACE_NOTICE : message === 'OPC_BUSINESS_CONFLICT' ? '这个账号已属于另一项业务，本次没有采用。请展开选题，修改为当前业务的账号后再采用；原请求已保留。' : '本次请求已明确拒绝（' + message + '），未提交此项修改。请核对刷新后的计划与账号，再明确重试。');
          } else setError(topicFailureMessage(cause));
        }
        await Promise.all([read.refetch(), view.refetch(), accountList.refetch(), topicDraft.refetch()]);
      });
    } catch (cause) { setError(topicFailureMessage(cause)); }
    finally { operationBusy.current = false; setWorking(false); }
  }
  async function send() {
    if (!sessionId || !input.trim() || pending || !turnPath.decided || stale || operationBusy.current) return;
    const visible = candidate ?? (topicDraft.data?.body?.length
      ? { body: topicDraft.data.body as PlanItem[], requestId: topicDraft.data.draftVersionId ?? '' } : null);
    const request = await topicImages.attach({ draftId, requestId: crypto.randomUUID(), input: input.trim() }); if (!request) return;
    await perform({ kind: 'chat', request, candidateAtSend:visible?structuredClone(visible):null }, true);
  }
  const opening = workspace.data?.opening as (ChatRequest & { executionId?: string | null }) | null | undefined;
  const refusedOpening = useTopicOpening({ opening, storageKey, executions: view.data?.executions,
    ready: Boolean(!stale && sessionId && turnPath.decided && view.data && !busy && !pending && workspace.data?.sourceAllowed),
    send: request => void perform({ kind: 'chat', request }) });

  // In flight in this tab, or answered by a saved reply: not an unknown outcome (only that one shows the retry notice).
  const pendingNow = useReleaseCompleted({ pending, inFlight: busy, executions: view.data?.executions, storageKey,
    onReleased: () => { if (pending?.kind === 'chat') stored(pending.request.requestId, pending.request.input); setPending(null); } });
  const start = useTopicRestart({ draftId, stale, sessionId, ready: Boolean(turnPath.decided && view.data && !busy && !pending), bind, setError,
    current: read.data?.report?.id, bound: workspace.data, refetch: workspace.refetch, send: request => void perform({ kind: 'chat', request }) });
  function adoptionRequest(snapshot: CandidateSnapshot, itemIds: string[], requestId = crypto.randomUUID()): AdoptTopicsRequest | null {
    if (stale || accountList.isFetching || accountList.error || !accountList.data) return null;
    const chosen = snapshot.body.filter(item => itemIds.includes(item.id));
    const unique = new Map(chosen.map(item => [item.platform + '::' + item.account, item]));
    if (!chosen.length || !unique.size) return null;
    return {
      draftId, requestId, expectedVersion: nextVersion, sourceDraftVersionId: snapshot.requestId,
      sourceVersionId: workspace.data?.sourceVersionId ?? '', body: chosen,
      accounts: [...unique.values()].map(item => ({
        platform: item.platform, account: item.account,
        expectedRevision: accounts.find(a => a.platform === item.platform && a.account === item.account)?.revision ?? null,
      })),
    };
  }
  async function adoptCurrent(itemIds: string[], requestId?: string) {
    if (!candidate || pending) return;
    const remaining = itemIds.filter(id => !adoptedItemIds.has(id));
    const request = adoptionRequest(candidate, remaining, requestId);
    if (!request) {
      setError(itemIds.some(id => adoptedItemIds.has(id))
        ? '所选选题已经采用并保存在资料库中，请选择尚未采用的选题。'
        : '请先选择要采用的具体选题。');
      return;
    }
    await perform({ kind: 'adoptTopics', request });
  }

  // Every completed Agent proposal is durably auto-saved as a draft version.
  // The execution id is also the stable save identity, so refresh, re-login and
  // two tabs converge on the same version instead of creating duplicate drafts.
  useEffect(() => {
    if (!executions || !workspace.data?.sourceVersionId || pending || busy || !topicDraft.data) return;
    const offered = [...executions].reverse().find(e => e.state === 'completed' && e.contentAvailable && parseCandidate(e.body ?? e.primaryBody));
    if (!offered || persistedExecution.current === offered.executionId) return;
    if (topicDraft.data.requestId === offered.executionId) {
      persistedExecution.current = offered.executionId;
      return;
    }
    const body = parseCandidate(offered.body ?? offered.primaryBody);
    if (!body) return;
    persistedExecution.current = offered.executionId;
    void perform({kind:'draft',request:{draftId,requestId:offered.executionId,executionId:offered.executionId,expectedVersion:topicDraft.data.version??0,sourceVersionId:workspace.data.sourceVersionId,body}});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [executions, workspace.data?.sourceVersionId, topicDraft.data?.version, pending, busy]);

  // Clear natural-language adoption from the Agent uses the same atomic action
  // as the card. Vague agreement never produces the action block and is inert.
  useEffect(() => {
    if (!executions || !candidate || pending || busy || accountList.isFetching || !accountList.data || accountList.error) return;
    const action = [...executions].reverse().find(e => e.state === 'completed' && parseAdoption(e.body ?? e.primaryBody));
    if (!action || adoptedExecution.current === action.executionId) return;
    const alreadyAdopted = (read.data?.handoffs ?? []).some(
      (handoff: { requestId?: string }) => handoff.requestId === action.executionId,
    );
    if (alreadyAdopted) {
      adoptedExecution.current = action.executionId;
      return;
    }
    const ids = parseAdoption(action.body ?? action.primaryBody);
    if (!ids) return;
    // The consent applies to the exact candidate visible when this user turn
    // was sent, never a later edit from another tab with the same item IDs.
    let frozen:CandidateSnapshot|null=null;
    try { frozen=JSON.parse(localStorage.getItem('opc-topic-adoption-context:'+sessionId+':'+action.executionId)??'null') as CandidateSnapshot|null; }
    catch { return; }
    if (!frozen || !Array.isArray(frozen.body) || !frozen.body.every(item=>typeof item?.id==='string') ||
        JSON.stringify(frozen.body)!==JSON.stringify(candidate.body)) return;
    const stored=candidateKey?localStorage.getItem(candidateKey):null;
    if (stored) {
      try { if (JSON.stringify((JSON.parse(stored) as CandidateSnapshot).body)!==JSON.stringify(frozen.body)) return; }
      catch { return; }
    }
    const consented = consentedForCandidate(action.input, frozen.body);
    if (!consented || consented.length !== ids.length || consented.some(id => !ids.includes(id))) return;
    const request = adoptionRequest(frozen, ids.filter(id => !adoptedItemIds.has(id)), action.executionId);
    if (!request) return;
    adoptedExecution.current = action.executionId;
    void perform({ kind: 'adoptTopics', request });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [executions, candidate, pending, busy, read.data?.handoffs, accountList.data, accountList.isFetching, accountList.error]);

  if (read.isLoading || workspace.isLoading) return <WorkspaceSkeleton area="topics" label="选题工作空间读取中"/>;
  if (read.data?.conversationDeleted) return <ReadonlyDraftView draftId={draftId} draft={read.data}/>;
  if (read.error || workspace.error || (pinned !== undefined && sessionId !== pinned)) {
    const limited=statusOf(read.error??workspace.error)===429;
    return <main className="p-6">
      <p role="alert">{limited?'读取请求过多，请稍后重试。':'当前工作空间不可用，或你无权访问此定位草稿。'}</p>
      {limited&&<button disabled={read.isFetching||workspace.isFetching} onClick={()=>{
        if(read.error)void read.refetch();
        if(workspace.error)void workspace.refetch();
        if(accountList.error)void accountList.refetch();
        if(topicDraft.error&&sessionId)void topicDraft.refetch();
      }}>重新读取对话</button>}
      <Link className="underline" href={`/app/positioning/${draftId}`}>返回定位</Link>
    </main>;
  }
  const bound = Boolean(workspace.data?.bound);
  const sourceAvailable = workspace.data?.sourceAllowed !== false;
  const lastOpen = Boolean(executions?.length && !['completed', 'cancelled'].includes(executions.at(-1)!.state));
  const pendingOutgoing = outgoing && !executions?.some(e => e.executionId === outgoing.executionId) ? outgoing : null;
  // Everything about the latest turn sits directly under it, in the conversation.
  const lastReply = executions?.filter(e => e.state === 'completed').at(-1);
  const stuckAdoption = lastReplyAdoptionNotice(sessionId, lastReply, candidate?.body ?? null, adoptedItemIds);
  const tailNotices: ChatNotice[] = [
    ...(pendingNow === 'unknown' && pending ? [{ id: 'pending', tone: 'warning' as const, label: '待确认的操作', actions: [{ label: CHAT_ACTION.retry, disabled: busy, onClick: () => void perform(pending) }],
      text: '上一项操作的结果尚未确认（完整原请求已冻结）。重试会核对原消息、保存或采纳，不新建身份。' }] : []),
    ...(busy && !lastOpen ? [{ id: 'busy', tone: 'status' as const, busy: true, text: '正在处理，请稍候…' }] : []),
    ...(notice ? [{ id: 'notice', tone: 'success' as const, text: notice }] : []),
    ...(error ? [{ id: 'error', tone: 'error' as const, text: error }] : []),
    ...(stuckAdoption && !busy && !pending ? [{ id: 'adoption', tone: 'warning' as const, text: stuckAdoption }] : []),
    ...(free.error ? [{ id: 'free', tone: 'error' as const, text: free.error }] : []),
  ];
  const savedHere = plans.filter(plan => plan.topicSessionId === sessionId).flatMap(plan => plan.body ?? []);
  const options=candidate?.body??(topicDraft.data?.body as PlanItem[]|undefined)??[];
  const adoptedTopics = [...new Map([...savedHere, ...(candidate?.body ?? [])]
    .filter(item => adoptedItemIds.has(item.id)).map(item => [item.id, item])).values()];

  return (
    <WorkspaceFrame area="topics" activeTopicId={sessionId} rightOpen={panelOpen} onToggleRight={()=>setPanelOpen(value=>!value)}
     right={<div className={topicStyles.resultPanel}>
      {sessionId&&<PreviousChatNotes sessionId={sessionId}/>}
      <header><h2>已采用选题</h2><p>整体规划 · 已采用 {adoptedItemIds.size} 项 · 已创建 {handoffItems.length} 项工作</p></header>
      <div className={topicStyles.resultBody}><p>候选留在对话中；只有明确采用的选题才进入资料库。点“继续内容工作”后，AI 会接着引导你继续这条内容。</p>
        {adoptedTopics.length ? adoptedTopics.map(item=><div key={item.id} className={topicStyles.adoptedRow}><strong>{item.title}</strong><small>采用账号 · {item.platform} · {item.account}</small>{topicLink(item)&&<Link href={topicLink(item)!}>继续内容工作 →</Link>}</div>) : <p>还没有采用选题。先在对话中看理由、作选择。</p>}
      </div>
    </div>}><main className={`${topicStyles.main} relative`} {...topicImages.drop.props}><ImageDropHint show={topicImages.drop.dragging}/>
      {writing&&<WriteTopicDialog items={options} saved={adoptedTopics} adopted={handoffItems} input={writing.input} suggested={writing.id} notice={error}
        busy={busy||!!pending||stale} close={()=>setWriting(null)} adopt={id=>void adoptCurrent([id])}/>}
      <header className={topicStyles.top}>
        <h1>{selected ? '对话' : '第一批选题'}</h1>
        <div><span>整体规划 · 选题工作</span><button type="button" onClick={()=>setInfoOpen(true)}>工作信息</button></div>
      </header>

      {!bound && (
        <section className="mx-auto w-full max-w-2xl p-6">
          <h2 className="text-lg font-semibold">开始第一周选题</h2>
          <p className="mt-3 text-sm text-[var(--text-secondary)]">
            确认定位不会自动生成选题。这里会创建一个绑定本次确认定位版本与你当前方法修订的工作对话；
            你可以反复对话、修改候选，之后再明确采纳。点击开始即同意使用 AI 生成首轮选题；生成与采纳独立。
          </p>
          {!read.data?.report?.available && (
            <p role="status" className="mt-3 text-sm">
              请先完成并确认正式定位，或保留原有已付费请求的恢复入口。
            </p>
          )}
          <Button className="mt-4" disabled={busy || !read.data?.report?.available} onClick={start}>
            开始选题工作对话
          </Button>
        </section>
      )}

      {bound && !sourceAvailable && (
        <p role="status" className="border-b border-[var(--border-primary)] bg-[var(--bg-secondary)] px-4 py-3 text-center text-sm">
          这个工作空间绑定的定位版本已不可用，暂不能继续派发新的请求；原对话、候选与承接记录仍然保留。
        </p>
      )}

      {bound && sourceAvailable && (
        <>
          {stale && <StaleWorkspaceNotice draftId={draftId} busy={busy} onStart={() => void start()} />}
          <div ref={scrollArea} onScroll={rememberScroll} className="min-h-0 flex-1 overflow-y-auto" aria-label="选题对话记录">
            {!executions?.length && (
              <div className="mx-auto flex min-h-48 max-w-xl flex-col items-center justify-center px-6 py-10 text-center">
                <img className="mb-3 h-8 w-8" src="/graylum-logo.png" alt="" />
                <p className="text-sm text-[var(--text-tertiary)]">
                  {opening && refusedOpening !== opening.requestId ? '正在恢复你已同意的首轮选题请求。' : '说一句你想先解决的问题，例如「先给我一版第一周选题，我再改」。'}
                </p>
              </div>
            )}
            <section className={topicStyles.transcript}>
              {executions?.map((e) => (
                <article key={e.executionId} className="space-y-3">
                  {e.input && <TopicUserMessage text={e.input} photos={e.turnId === undefined ? undefined : topicImages.photosOf(e.turnId)}/>}
                  <div className={topicStyles.assistantTurn}>
                    <img className={topicStyles.agentAvatar} src="/graylum-logo.png" alt="" />
                    <div className={topicStyles.assistantMessage}>
                      <span className={topicStyles.agentName}>Graylum · AI 自媒体陪跑教练</span>
                      {topicReplyText(e) !== null && <MessageMarkdown className={topicStyles.reply} text={topicReplyText(e)!} />}
                      <ChatNoticeList notices={[turnRunningNotice(e)]} />
                      {e.state === 'completed' &&
                        (() => {
                          const action=offer(e.body??e.primaryBody);
                          if(action?.kind==='write'&&e===executions.at(-1)&&e.input&&(options.length||adoptedTopics.length))
                            return <button className={topicStyles.action}
                            disabled={busy||!!pending||stale} onClick={()=>setWriting({input:e.input!,id:action.id})}>确认写稿要求</button>;
                          const body = parseCandidate(e.body ?? e.primaryBody);
                          if (!body) return null;
                          const current=topicDraft.data?.requestId===e.executionId;
                          return <div className={topicStyles.group} aria-label={'本轮建议的 '+body.length+' 条选题'}>
                            {(current&&candidate?candidate.body:body).map((item,index)=>{
                              const adopted=adoptedItemIds.has(item.id);
                              return <section key={item.id} className={topicStyles.card}>
                                <p className={topicStyles.meta}>选题账号 · {item.platform} · {item.account} · {item.day}</p>
                                <h3>{index+1}. {item.title}</h3>
                                <p className={topicStyles.brief}>{item.brief}</p>
                                {current&&(adopted&&topicLink(item)?<Link className={topicStyles.action} href={topicLink(item)!}>继续这条内容工作</Link>:<button className={topicStyles.action} disabled={busy||Boolean(pending)||adopted||stale} onClick={()=>void adoptCurrent([item.id])}>{adopted?'已采用':'采用这个选题'}</button>)}
                                {!current&&<p className={topicStyles.old}>过往建议 · 仅供查看</p>}
                              </section>;
                            })}
                            <p className={topicStyles.note}>候选留在对话中；只有明确采用的选题才进入资料库。右侧只显示已采用的选题。</p>
                          </div>;
                        })()}
                    </div>
                  </div>
                </article>
              ))}
              {pendingOutgoing && <TopicUserMessage pending text={pendingOutgoing.text} photos={pendingOutgoing.photos}>
                <ChatPendingStatus sending={busy} /></TopicUserMessage>}
              <ChatNoticeList notices={tailNotices} />
            </section>
          </div>
          <footer className={composerStyles.zone}>
            <div className={composerStyles.wrap}>
              <WorkComposer references={false} maxLength={8000} value={input} onChange={updateInput}
                sendDisabled={stale||busy||!turnPath.decided||Boolean(pending)||Boolean(view.data?.activeExecution)||free.busy}
                images={topicImages.images} onSend={skill=>{if(skill)void free.send(input,skill,topicImages.images.images);else void send();}}/>
              <p className={composerStyles.note}>
                候选会自动保存；只有你明确采用的具体选题才会进入资料库。
              </p>
            </div>
          </footer>
        </>
      )}

      {!(bound && sourceAvailable) && <ChatNoticeList className="mx-auto w-full max-w-2xl shrink-0 px-6 pb-4" notices={tailNotices} />}
    </main>{infoOpen&&<div className={topicStyles.infoBackdrop} onMouseDown={event=>{if(event.target===event.currentTarget)setInfoOpen(false);}}><section role="dialog" aria-modal="true" aria-label="工作信息" className={topicStyles.infoDialog}><header><h2>工作信息</h2><button type="button" aria-label="关闭工作信息" onClick={()=>setInfoOpen(false)}>×</button></header><p>本工作绑定正式定位 v{workspace.data?.sourceVersion??'—'} 与原选题方法修订。查看不会生成或采用。</p><div><Link href={`/app/positioning/${draftId}`}>查看原定位</Link><Link href={'/app/library?returnTo='+encodeURIComponent('/app/positioning/'+draftId+'/topics?session='+sessionId)}>打开资料库</Link></div></section></div>}</WorkspaceFrame>
  );
}
export default function TopicWorkspacePage() {
  const query = useSearchParams(), selected = query.get('session') ?? undefined;
  const { draftId } = useParams<{draftId:string}>();
  return <RouteDraftArchiveGate>{query.get('new') === '1' && selected === undefined
    ? <NewTopic key={draftId} draftId={draftId}/>
    : <TopicWorkspaceContent key={draftId+':'+selected} selected={selected}/>}</RouteDraftArchiveGate>;
}
