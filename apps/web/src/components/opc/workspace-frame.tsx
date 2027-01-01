'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {workWriteRefusal,opcRejectedCopy} from '@/lib/opc-error-copy';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ChevronLeft, Grid2X2, LogOut, PanelRightClose, Sparkles, UserRound, X } from 'lucide-react';
import { trpc } from '@/trpc/client';
import { sidebarCreditsLabel } from './credits-label';
import { FreeChatContext } from '@/lib/balance-cut';
import { useCreditsBalance } from '@/hooks/use-credits';
import { signOutToHome } from '@/lib/sign-out';
import { accountDisplayName, membershipText } from '@/lib/account-presentation';
import dynamic from 'next/dynamic';
import { ContentErasureDialog } from './content-erasure-dialog';
import { ConversationDeleteDialog } from './conversation-delete-dialog';
import { AttachAccountDialog } from './attach-account-dialog';
import { indexChats, type ChatRow } from './chat-history';
import { useChatFlag } from './use-chat-flag';
import { ConversationRow } from './conversation-row';
import { DraftRow, type UnassignedDraft } from './draft-row';
import { activeDraftOf, activeTopicsOf, groupsHolding, useRevealActiveDraft } from './rail-active-draft';
import { accountHasContent, deletedDraftIds } from '@/lib/live-positioning';
import { useDraftRename } from './use-draft-rename';
import { shownBusinessName } from './positioning-name';
import { useRailGoldTools } from './rail-gold-tools';
import { GoldToolsContext } from './gold-tools-context';
import { useSidebarReviewMarks } from './use-sidebar-review-marks';
import { useConversationRename } from '@/hooks/use-conversation-rename';
import { useConversationErasure } from '@/hooks/use-conversation-erasure';
import { useContentErasureSync } from '@/hooks/use-content-erasure';
import type { ContentErasureTarget } from '@/lib/content-erasure';
import { QueryNotice } from './query-notice';
import {
 AnnouncementBar, GlobalHeader, RailAccount, RailBottom, RailEmpty, RailGroup, RailHistory, RailNotices, RailStrategyRow, RailView,
 RailTopicsRow, RailWorkThread, type RailArea,
} from './rail-view';
import { PhoneTabs, type PhoneTab } from './phone-tabs';
import { useAnnouncementOpen } from './use-announcement';
import { useKeyboardInset } from './use-keyboard-inset';
import { useAccountDiscussion } from './use-account-discussion';
import { LanguageSwitch } from '@/components/layout/LanguageSwitch';
import styles from './workspace-frame.module.css';
import { READ_RETRY } from '@/trpc/read-retry';
// The data review's name table (小红书, 抖音, TikTok …): a platform is stored by its code and shown by its name.
import { platformName } from '@/components/publish-monitor/labels';
import { AccountAvatar } from '@/components/profile/AccountAvatar';

const StrategyOverviewDialog = dynamic(() => import('./strategy-overview-dialog').then(m => m.StrategyOverviewDialog));

type Item = {workItemId:string;sessionId:string;title:string;chatName?:string;uiRevision?:number;pinned?:boolean;archived?:boolean;deleted?:boolean;brief:string|null;day:string;revision:number;contentType?:string;lastActivityAt?:string};
type Account = {projectId:string;platform:string;account:string;displayName?:string;uiRevision?:number;strategyDraftId?:string|null;pendingStrategyDraftId?:string|null;sourceVersionId?:string|null;sourceVersion?:number|null;profile?:Record<string,{label?:string;value?:string;status?:string}>|null;items:Item[]};
type Business = {businessId:string;accounts:Account[]};
type Draft = UnassignedDraft&{topicSessions?:Array<{sessionId:string;number:number}>;createdAt?:string;currentVersion?:number};

/** The accepted U0/U1 shell, with real owned OPC projections instead of demo state. */
export function WorkspaceFrame({children,right,rightOpen=true,onToggleRight,activeWorkItemId,activeTopicId,area='chat',notice,revealRight,
 turnBusy=false,idleMenuReady=false,phoneBar}:{
 children:ReactNode;
 /** A conversation turn is running: the sidebar does not show the balance its freeze leaves (credits-label.ts). */
 idleMenuReady?:boolean;turnBusy?:boolean;right?:ReactNode;rightOpen?:boolean;onToggleRight?:()=>void;
 /** Changes to a new number when the page wants the right panel shown, also on a phone (where it is an overlay). */
 revealRight?:number;
 activeTopicId?:string;activeWorkItemId?:string;area?:RailArea;notice?:string;
 /** A phone's row above the conversation after the way back (the positioning page's title and 清单 button); it then opens the
  *  right panel itself, so the frame's own button is not drawn. */
 phoneBar?:ReactNode;
}){
 // A phone's bottom bar (Owner 2026-11-12, phone plan A). The conversation and topics pages do not show it: there the message box
 // sits at the foot of the screen. Everywhere else it replaces the drawer, so the button that opened the drawer goes (CSS, data-tabs).
 const phoneTab:PhoneTab|null=area==='chat'||area==='topics'?null:area==='start'||area==='history'?'chats':'tools';
 // The conversation pages fill a phone's screen and keep the message box above the on-screen keyboard (use-keyboard-inset.ts).
 useKeyboardInset(!phoneTab);
 const [mobileNav,setMobileNav]=useState(false),[mobileRight,setMobileRight]=useState(false);
 // Reveal before the next animation frame, when the checklist requests field focus.
 useLayoutEffect(()=>{if(revealRight)setMobileRight(true);},[revealRight]);
 const [archiveView,setArchiveView]=useState(false),[menuId,setMenuId]=useState(''),[menuPosition,setMenuPosition]=useState({top:0,left:0});
 const [renameId,setRenameId]=useState(''),[renameValue,setRenameValue]=useState(''),[confirmDelete,setConfirmDelete]=useState(''),[uiError,setUiError]=useState('');
 const [renameAccountId,setRenameAccountId]=useState(''),[renameAccountValue,setRenameAccountValue]=useState('');
 const [strategyAccount,setStrategyAccount]=useState<Account|null>(null);
 // The announcement under the top bar: closing it is remembered in the browser (use-announcement.ts), not for this visit only.
 const [noticeOpen,closeNotice]=useAnnouncementOpen();
 const [bottomPanel,setBottomPanel]=useState<'credits'|'profile'|'feedback'|null>(null);
 const [popoverPosition,setPopoverPosition]=useState({left:264,bottom:16,maxHeight:600});
 const [feedbackDraft,setFeedbackDraft]=useState({title:'',description:'',category:'technical_support'});
 const [feedbackError,setFeedbackError]=useState(''),[feedbackSent,setFeedbackSent]=useState(false),[loggingOut,setLoggingOut]=useState(false);
 const [groupOpen,setGroupOpen]=useState<Record<string,boolean>>({});
 const discussion=useAccountDiscussion();
 const router=useRouter();
 const [erasing,setErasing]=useState<{target:ContentErasureTarget;name:string;related?:string[]}|null>(null);
 // Leave a page whose conversation or work was just deleted, here or in another tab.
 const leaveErased=useCallback((target:ContentErasureTarget)=>{
  const session=new URL(location.href).searchParams.get('session');
  const current=target.kind==='session'?(activeTopicId??session)===target.id:target.kind==='artifact'&&activeWorkItemId===target.id;
  if(current)router.replace('/app/positioning');
 },[activeWorkItemId,activeTopicId,router]);
 useContentErasureSync(leaveErased);
 const leaveConversation=useCallback((id:string)=>leaveErased({kind:'session',id}),[leaveErased]);
 const conversationErasure=useConversationErasure(leaveConversation);
 const conversationRename=useConversationRename();
 const [deletingConversation,setDeletingConversation]=useState<{id:string;name:string;related?:string[];work?:Item}|null>(null);
 const [attaching,setAttaching]=useState<{draftId:string;name:string}|null>(null);
 function startErasure(kind:ContentErasureTarget['kind'],id:string,name:string,related?:string[]){setMenuId('');setErasing({target:{kind,id},name,related});}
 /** The row's "⋯" menu opens below its button, kept inside the window (ChatGPT/Claude style). */
 const menuTrigger=useRef<HTMLElement|null>(null);
 // Esc closes an open row menu and returns focus to its "⋯" button; a press anywhere outside the menu closes it too (MOBILE-UX:
 // a tap on blank space did nothing, on the phone and in the desktop rail). Its own "⋯" button still toggles it.
 useEffect(()=>{
  if(!menuId)return;
  function onEscape(event:KeyboardEvent){
   if(event.key!=='Escape')return;
   setMenuId('');menuTrigger.current?.focus();
  }
  function onOutside(event:PointerEvent){
   const target=event.target instanceof Element?event.target:null;
   if(target?.closest('[role="menu"]')||(target&&menuTrigger.current?.contains(target)))return;
   setMenuId('');
  }
  window.addEventListener('keydown',onEscape);document.addEventListener('pointerdown',onOutside,true);
  return()=>{window.removeEventListener('keydown',onEscape);document.removeEventListener('pointerdown',onOutside,true);};
 },[menuId]);
 function openRowMenu(event:{currentTarget:HTMLElement},id:string){
  menuTrigger.current=event.currentTarget;
  const rect=event.currentTarget.getBoundingClientRect();
  const top=Math.max(8,Math.min(window.innerHeight-236,rect.bottom+4));
  setMenuPosition({top,left:Math.max(8,Math.min(window.innerWidth-186,rect.right-178))});
  setMenuId(current=>current===id?'':id);setConfirmDelete('');
 }
 const pathname=usePathname();
 const [workReturn,setWorkReturn]=useState('');
 useEffect(()=>{
  const current=location.pathname+location.search;
  if(/^\/app\/(runtime|positioning\/[^/?]+)(\/topics)?(?:[?]|$)/.test(current)){
   sessionStorage.setItem('opc-work-return',current);setWorkReturn(current);
  }else setWorkReturn(sessionStorage.getItem('opc-work-return')??'');
 },[pathname,activeWorkItemId,activeTopicId]);
 const returnParam=workReturn?'?returnTo='+encodeURIComponent(workReturn):'';
 const library=trpc.opc.library.useQuery({search:'',from:null,to:null});
 const drafts=trpc.opc.list.useQuery();
 const conversations=trpc.opc.conversations.useQuery(undefined,{staleTime:0});
 const visibleConversations=(conversations.data??[]).filter(row=>!conversationErasure.hidden.has(row.sessionId));
 const businesses=(library.data?.businesses??[]) as Business[];
 const draftList=(drafts.data?.drafts??[]) as Draft[];
 const chats=indexChats(visibleConversations,draftList),flag=useChatFlag(businesses);
 const inView=(row:ChatRow)=>Boolean(row.archived)===archiveView;

 const profile=trpc.user.getUserProfile.useQuery();
 const shownName=accountDisplayName(profile);
 // PUBLISH-MONITOR PR-7: 数据复盘 becomes a link once its admin switch is on (public booleans, no user data).
 const publishMonitor=trpc.publishMonitor.features.useQuery(undefined,{staleTime:300_000,...READ_RETRY});
 // The jury's mark on a draft row, asked with the lists above (use-sidebar-review-marks.ts).
 const reviewMarks=useSidebarReviewMarks(),reviewNote=reviewMarks.note;
 // 多模型对比 and 评审团, offered in the message box's "+" menu (gold-tools-context.ts); their dialogs stay with the frame.
 const goldTools=useRailGoldTools({
  enabled:area!=='library',navigate:href=>router.push(href),beforeOpen:()=>setMobileNav(false),
 });
 const gold=useMemo(()=>({onCompare:goldTools.onCompare,onJury:goldTools.onJury}),[goldTools.onCompare,goldTools.onJury]);
 const historyRef=useRef<HTMLDivElement>(null);
 const sidebarActor=profile.data?.id;
 const [restoredActor,setRestoredActor]=useState<string>();
 const pendingScroll=useRef<number|null>(null);
 const restoringScroll=useRef(false);
 const sidebarTouched=useRef(false);
 const previousSidebarActor=useRef<string|undefined>(undefined);
 const sidebarSnapshot=useRef({groupOpen,archiveView});
 sidebarSnapshot.current={groupOpen,archiveView};
 const saveSidebar=useCallback(()=>{
  if(!sidebarActor||restoredActor!==sidebarActor)return;
  try{sessionStorage.setItem('opc-sidebar-view:'+sidebarActor,JSON.stringify({...sidebarSnapshot.current,scrollTop:pendingScroll.current??historyRef.current?.scrollTop??0}));}catch{/* View preferences must not block navigation. */}
 },[sidebarActor,restoredActor]);
 function takeSidebarControl(){sidebarTouched.current=true;pendingScroll.current=null;restoringScroll.current=false;}
 useLayoutEffect(()=>{
  if(!sidebarActor)return;
  if(previousSidebarActor.current&&previousSidebarActor.current!==sidebarActor)sidebarTouched.current=false;
  previousSidebarActor.current=sidebarActor;
  let saved:Record<string,unknown>={};
  try{const value=JSON.parse(sessionStorage.getItem('opc-sidebar-view:'+sidebarActor)??'null');if(value&&typeof value==='object')saved=value;}catch{/* Ignore invalid view preferences. */}
  setGroupOpen(saved.groupOpen&&typeof saved.groupOpen==='object'?Object.fromEntries(Object.entries(saved.groupOpen).filter(([,value])=>typeof value==='boolean')):{});
  setArchiveView(saved.archiveView===true);
  pendingScroll.current=sidebarTouched.current?null:typeof saved.scrollTop==='number'&&Number.isFinite(saved.scrollTop)?Math.max(0,saved.scrollTop):0;
  restoringScroll.current=pendingScroll.current!==null;setRestoredActor(sidebarActor);
 },[sidebarActor]);
 // Wait for every list and the restored expansion state before measuring. A
 // pointer/wheel/key action takes control, so delayed data never moves the user.
 useLayoutEffect(()=>{
  if(!sidebarActor||restoredActor!==sidebarActor||!library.isSuccess||!drafts.isSuccess||!conversations.isSuccess||pendingScroll.current===null)return;
  let frame=0;
  const restore=()=>{const element=historyRef.current;if(!element||pendingScroll.current===null)return;element.scrollTop=pendingScroll.current;};
  restore();
  frame=requestAnimationFrame(()=>{restore();frame=requestAnimationFrame(()=>{if(pendingScroll.current!==null){restore();pendingScroll.current=null;restoringScroll.current=false;saveSidebar();}});});
  return()=>cancelAnimationFrame(frame);
 },[sidebarActor,restoredActor,library.isSuccess,drafts.isSuccess,conversations.isSuccess,library.data,drafts.data,conversations.data,groupOpen,archiveView,saveSidebar]);
 useEffect(()=>{saveSidebar();},[groupOpen,archiveView,saveSidebar]);
 const credits=useCreditsBalance();
 const idleCredits=useRef<number|null>(null);
 const shown=sidebarCreditsLabel({status:credits.status,credits:credits.credits,busy:turnBusy,lastIdle:idleCredits.current});
 idleCredits.current=shown.idle;
 const createTicket=trpc.ticket.createTicket.useMutation();
 const changeWorkUi=trpc.opc.workUiChange.useMutation();
 const changeAccountUi=trpc.opc.accountUiChange.useMutation();
 useEffect(()=>{try{const saved=sessionStorage.getItem('opc-feedback-draft');if(saved)setFeedbackDraft(JSON.parse(saved));}catch{/* Keep a fresh local form if an old draft is unreadable. */}},[]);
 useEffect(()=>{if(!bottomPanel)return;function onEscape(event:KeyboardEvent){if(event.key==='Escape')setBottomPanel(null);}window.addEventListener('keydown',onEscape);return()=>window.removeEventListener('keydown',onEscape);},[bottomPanel]);
 function openBottomPanel(panel:'credits'|'profile'|'feedback',element:HTMLElement){
  if(bottomPanel===panel){setBottomPanel(null);return;}
  const box=element.getBoundingClientRect(),width=272;
  setPopoverPosition({left:Math.max(8,Math.min(box.right+8,window.innerWidth-width-8)),bottom:panel==='profile'?20:Math.max(8,window.innerHeight-box.bottom),maxHeight:Math.max(160,box.bottom-16)});
  setBottomPanel(panel);setFeedbackError('');
 }
 function updateFeedback(patch:Partial<typeof feedbackDraft>){setFeedbackDraft(current=>{const next={...current,...patch};sessionStorage.setItem('opc-feedback-draft',JSON.stringify(next));return next;});}
 async function submitFeedback(){if(createTicket.isPending)return;const title=feedbackDraft.title.trim(),description=feedbackDraft.description.trim();if(!title||!description){setFeedbackError('请填写工单标题和问题描述。');return;}setFeedbackError('');try{await createTicket.mutateAsync({title,description,category:feedbackDraft.category,attachments:[]});sessionStorage.removeItem('opc-feedback-draft');setFeedbackDraft({title:'',description:'',category:'technical_support'});setFeedbackSent(true);}catch{setFeedbackError('提交结果未确认，请在“我的工单”核对后再尝试，避免重复提交。');}}
 // To the home page, as every 退出 on a signed-in page (lib/sign-out.ts); a sign-out that failed leaves the button usable.
 async function signOut(){if(loggingOut)return;setLoggingOut(true);if(!await signOutToHome())setLoggingOut(false);}

 const platforms=new Map<string,Account[]>();
 // Owner 2026-12-20 (g-graylum#1182): an account's binding can still name a strategy whose conversation was deleted; that strategy
 // is gone for the user, so it is dropped before the account is shown (or left out when nothing else lives under it).
 const deleted=deletedDraftIds(drafts),live=(id?:string|null)=>id&&!deleted.has(id)?id:null;
 const liveAccounts=(accounts:Account[])=>accounts.map(account=>({...account,strategyDraftId:live(account.strategyDraftId),
  pendingStrategyDraftId:live(account.pendingStrategyDraftId)}));
 // An account with nothing left under it (its positioning deleted, no work) is not listed (live-positioning.ts).
 for(const business of businesses)for(const account of liveAccounts(business.accounts).filter(a=>accountHasContent(a)
  ||chats.free.has(a.projectId)||chats.bound.has(a.projectId))){
  const group=platforms.get(account.platform)??[];group.push(account);platforms.set(account.platform,group);
 }
 const listedAccounts=[...platforms.values()].flat();
 const assigned=new Set(listedAccounts.map(account=>account.strategyDraftId).filter(Boolean));
 // Only the open menu needs the confirmed account's method. An unfinished draft keeps its direct link.
 const menuAccount=listedAccounts.find(account=>account.sourceVersionId&&menuId==='strategy:'+account.projectId);
 const menuSchema=trpc.opc.accountStrategySchema.useQuery({accountProjectId:menuAccount?.projectId??''},{enabled:!!menuAccount,retry:false});
 const discussionNotice=menuSchema.data?.registrationId==='sim-blank-seven'?'模拟报告不能改定位'
  :menuSchema.isLoading?'正在读取定位…':undefined;
 // A deleted positioning conversation leaves the rail (Owner 2026-12-20, replacing the read-only row of 2026-10-14).

 const strategyArchived=(id?:string|null)=>Boolean(chats.index.get(draftList.find(d=>d.draftId===id)?.sessionId??'')?.archived);
 const loose=chats.loose(assigned).filter(inView);
 const unassigned=draftList.filter(draft=>!assigned.has(draft.draftId)&&!draft.conversationDeleted);
 const draftRename=useDraftRename(businesses as Array<Business&{revision?:number}>,()=>Promise.all([library.refetch(),drafts.refetch()]));
 function deleteStrategy(draftId:string,accountName:string){
  const session=draftList.find(draft=>draft.draftId===draftId)?.sessionId;setMenuId('');
  if(session)setDeletingConversation({id:session,name:accountName+' · 定位策略',related:[draftId]});
 }
 // The positioning on screen: marked in the rail, its groups opened and scrolled into view (rail-active-draft.ts).
 // A positioning's 第一周选题 page marks its own row, not the positioning's (g-graylum#1182); both reveal the same groups.
 const shownDraft=activeDraftOf(pathname),activeTopics=activeTopicsOf(pathname),activeDraft=activeTopics?null:shownDraft;
 function chatRow(row:ChatRow<Item>){
  if(row.work)return recordMenu(row.work);
  const id='conversation:'+row.sessionId;
  return <ConversationRow key={id} conversation={row} readOnly={flag.readOnly(row)} menuOpen={menuId===id} menuPosition={menuPosition}
   active={!!row.draftId&&row.draftId===activeTopics&&row.sessionId===(activeTopicId??draftList.find(d=>d.draftId===row.draftId)?.topicSessionId)}
   onOpenMenu={event=>openRowMenu(event,id)} onCloseMenu={()=>setMenuId('')} onFlag={key=>void flag.change(row,key)}
   onDelete={()=>setDeletingConversation({id:row.sessionId,name:conversationRename.titleOf(row.sessionId,row.title)})} rename={conversationRename}/>;
 }
 function allLink(account:string){
  const params=new URLSearchParams({account,state:archiveView?'archived':'all'});
  if(workReturn)params.set('returnTo',workReturn);
  return <Link className={styles.older} href={'/app/workbench/search?'+params}>查看全部对话 →</Link>;
 }
 const accountRows=new Map([...platforms.values()].flat().map(a=>[a.projectId,
  chats.account(a).filter(inView)]));
 const archivedStrategy=(id:string,name:string)=>{
  const row=chats.index.get(draftList.find(d=>d.draftId===id)?.sessionId??'');
  return row?.archived&&<div className={styles.threadRow} key={id}>
   <Link className={styles.thread} href={'/app/positioning/'+id}>{name} · 定位策略</Link>
   <button className="shrink-0 px-2 text-xs" onClick={()=>void flag.change(row,'archived')}>恢复</button>
  </div>;
 };
 const archivedDrafts=unassigned.filter(d=>strategyArchived(d.draftId));
 const hasArchivedStrategy=draftList.some(d=>!d.conversationDeleted&&strategyArchived(d.draftId));
 const unfiled=unassigned.flatMap(d=>chats.topics(d)).filter(inView);
 // Only after the rail restored this user's open groups (else the restore folds the group again), and its scroll before the scroll.
 useRevealActiveDraft({draftId:shownDraft,groups:shownDraft?groupsHolding(shownDraft,unassigned,platforms):[],
  ready:library.isSuccess&&drafts.isSuccess&&conversations.isSuccess&&Boolean(sidebarActor)&&restoredActor===sidebarActor&&!archiveView,
  scrollSettled:()=>pendingScroll.current===null,historyRef,setGroupOpen});
 async function changeRecord(item:Item,action:'rename'|'pin'|'unpin'|'archive'|'restore'|'delete',name?:string){
  if(changeWorkUi.isPending)return;
  const key='opc-work-ui:'+item.workItemId;
  const raw=sessionStorage.getItem(key);
  const frozen=raw?JSON.parse(raw) as {workItemId:string;requestId:string;expectedRevision:number;action:typeof action;name?:string}:{workItemId:item.workItemId,requestId:crypto.randomUUID(),expectedRevision:item.uiRevision??1,action,...(name?{name}: {})};
  if(raw&&(frozen.action!==action||frozen.name!==name)){setUiError('上次操作的结果待核实，请先恢复同一操作。');return;}
  sessionStorage.setItem(key,JSON.stringify(frozen));setUiError('');
  try{await changeWorkUi.mutateAsync(frozen);sessionStorage.removeItem(key);await library.refetch();setMenuId('');setRenameId('');setConfirmDelete('');}
  catch(cause){const code=workWriteRefusal(cause);if(code){sessionStorage.removeItem(key);await library.refetch();setUiError(code==='OPC_CONTENT_BINDING'||code==='OPC_DENIED'?opcRejectedCopy(code,'topic'):'操作未保存（'+code+'）。列表已刷新，请核对后重试。');}else setUiError('结果暂不确定。原请求已保留；请重试同一操作，避免重复写入。');}
 }
 async function renameAccount(account:Account){
  if(changeAccountUi.isPending)return;
  const name=renameAccountValue.trim(),key='opc-account-ui:'+account.projectId;
  if(!name){setUiError('请输入账号显示名称。');return;}
  const raw=sessionStorage.getItem(key);
  const frozen=raw?JSON.parse(raw) as {accountProjectId:string;requestId:string;expectedRevision:number;name:string}:{accountProjectId:account.projectId,requestId:crypto.randomUUID(),expectedRevision:account.uiRevision??1,name};
  if(raw&&frozen.name!==name){setUiError('上次修改结果待核实，请先恢复原名称。');return;}
  sessionStorage.setItem(key,JSON.stringify(frozen));setUiError('');
  try{await changeAccountUi.mutateAsync(frozen);sessionStorage.removeItem(key);await library.refetch();setRenameAccountId('');}
  catch(cause){const code=cause instanceof Error?cause.message:'';if(['OPC_VERSION_CONFLICT','OPC_REQUEST_CONFLICT','OPC_DENIED','OPC_LIBRARY_INVALID'].includes(code)){sessionStorage.removeItem(key);await library.refetch();setUiError('账号名称未保存（'+code+'）。请核对最新状态。');}else setUiError('账号名称保存结果待核实；原请求已保留，请用同一名称恢复。');}
 }
 function recordMenu(item:Item){
  const name=item.chatName??item.title,open=menuId===item.workItemId;
  return <RailWorkThread key={item.workItemId} sessionId={item.sessionId} name={name} pinned={item.pinned}
   dateLabel={item.lastActivityAt?new Date(item.lastActivityAt).toLocaleDateString('zh-CN'):''} active={activeWorkItemId===item.workItemId}
   renaming={renameId===item.workItemId} renameValue={renameValue} onRenameValue={setRenameValue} onCancelRename={()=>setRenameId('')}
   onSaveRename={()=>void changeRecord(item,'rename',renameValue.trim())} menuOpen={open} menuPosition={menuPosition}
   onOpenMenu={event=>openRowMenu(event,item.workItemId)} archiveView={archiveView} confirming={confirmDelete===item.workItemId}
   onRename={()=>{setRenameId(item.workItemId);setRenameValue(name);setMenuId('');}}
   onPin={()=>void changeRecord(item,item.pinned?'unpin':'pin')} onArchive={()=>void changeRecord(item,'archive')}
   onRestore={()=>void changeRecord(item,'restore')}
   onRemove={()=>{if(confirmDelete===item.workItemId)void changeRecord(item,'delete');else setConfirmDelete(item.workItemId);}}
   onDeleteConversation={()=>{setMenuId('');setDeletingConversation({id:item.sessionId,name:name+' · 对话记录',work:item});}}
   onDeleteArtifact={()=>startErasure('artifact',item.workItemId,item.title+' · 稿件与成果')}/>;
 }

 return <FreeChatContext.Provider value={!!credits.freeV2}>
 <div className={styles.workspace} data-area={area} data-tabs={phoneTab?'':undefined}>
  <GlobalHeader area={area} onOpenNav={()=>setMobileNav(true)} dataReview={publishMonitor.data?.ownData===true}
    end={<LanguageSwitch idleAfter={idleMenuReady ? (area === 'chat' ? 'conversation' : 'content') : undefined}/>}/>
  {noticeOpen&&<AnnouncementBar notice={notice} returnParam={returnParam} onClose={closeNotice}/>}
  <div className={[styles.shell,right&&rightOpen?styles.withRight:'',mobileNav?styles.navOpen:'',mobileRight?styles.mobileRightOpen:'',!noticeOpen?styles.noNotice:''].join(' ')}>
   <RailView area={area} returnParam={returnParam} onCloseMobile={()=>setMobileNav(false)}>
    <RailHistory historyRef={historyRef} archiveView={archiveView} onToggleArchive={()=>setArchiveView(value=>!value)} onControl={takeSidebarControl}
     onScroll={()=>{setMenuId('');if(!restoringScroll.current&&pendingScroll.current===null)saveSidebar();}}>
     {[...platforms].map(([platform,accounts])=>{
      const visible=accounts.map(account=>{
       const showStrategy=Boolean(account.strategyDraftId)&&strategyArchived(account.strategyDraftId)===archiveView;
       return {account,showStrategy,items:accountRows.get(account.projectId)??[]};})
       .filter(row=>archiveView?row.showStrategy||row.items.length:true);
      if(!visible.length)return null;
      return <RailGroup key={platform} title={platformName(platform)} open={groupOpen['platform:'+platform]??true}
       onToggle={next=>setGroupOpen(current=>current['platform:'+platform]===next?current:{...current,['platform:'+platform]:next})}>
       {visible.map(({account,items,showStrategy})=>{
        const shown=items.slice(0,6);
        const accountName=account.displayName??account.account,renaming=renameAccountId===account.projectId;
        return <RailAccount key={account.projectId} name={accountName} open={groupOpen['account:'+account.projectId]??true}
         onToggle={next=>setGroupOpen(current=>current['account:'+account.projectId]===next?current:{...current,['account:'+account.projectId]:next})}
         renaming={renaming} renameValue={renameAccountValue} onRenameValue={setRenameAccountValue}
         onStartRename={()=>{setRenameAccountId(account.projectId);setRenameAccountValue(accountName);}}
         onSaveRename={()=>void renameAccount(account)} onCancelRename={()=>setRenameAccountId('')}>
         {showStrategy&&account.strategyDraftId?archiveView?archivedStrategy(account.strategyDraftId,accountName):
          <RailStrategyRow draftId={account.strategyDraftId} accountName={accountName}
          active={account.strategyDraftId===activeDraft}
          confirmed={Boolean(account.sourceVersionId)} statusLabel={account.sourceVersion?`当前 v${account.sourceVersion}`:'已确认'}
          reviewNote={reviewNote(account.strategyDraftId)} onOpen={()=>setStrategyAccount(account)}
          menuOpen={menuId==='strategy:'+account.projectId} menuPosition={menuPosition}
          onOpenMenu={event=>{menuTrigger.current=event.currentTarget;const rect=event.currentTarget.getBoundingClientRect();setMenuPosition({top:Math.max(8,Math.min(window.innerHeight-130,rect.bottom+4)),left:Math.max(8,Math.min(window.innerWidth-186,rect.right-178))});setMenuId(current=>current==='strategy:'+account.projectId?'':'strategy:'+account.projectId);}}
          onView={()=>{setMenuId('');setStrategyAccount(account);}} opening={discussion.opening}
          discussionNotice={menuAccount?.projectId===account.projectId?discussionNotice:undefined}
          onBackToDiscussion={()=>void discussion.open(account.projectId,()=>setMenuId(''))}
          onDelete={()=>deleteStrategy(account.strategyDraftId!,accountName)}/>:!account.strategyDraftId?<RailEmpty>定位策略待建立</RailEmpty>:null}
         {!archiveView&&!flag.readOnly({accountId:account.projectId})&&
          <Link prefetch={false} className={styles.thread} href={'/app/chats/'+account.projectId}>＋ 新对话</Link>}
         {shown.map(chatRow)}
         {allLink(account.projectId)}
        </RailAccount>;
       })}
      </RailGroup>;
     })}
     <QueryNotice error={conversations.error} loading={conversations.isPending} label="对话记录" retry={()=>conversations.refetch()}/>
     {loose.length>0&&<RailGroup title="未关联账号的对话" open={groupOpen.conversations??true}
      onToggle={next=>setGroupOpen(current=>current.conversations===next?current:{...current,conversations:next})}>
      {loose.slice(0,6).map(chatRow)}{allLink('unlinked')}
     </RailGroup>}
     {archiveView&&(unfiled.length>0||archivedDrafts.length>0)&&<RailGroup title="待归类" open={true}>
      {archivedDrafts.map(d=>archivedStrategy(d.draftId,shownBusinessName(d.businessName,d.createdAt)))}
      {unfiled.slice(0,6).map(chatRow)}{allLink('unlinked')}</RailGroup>}
     {!archiveView&&unassigned.length>0&&<RailGroup title="待归类" open={groupOpen.unassigned??true} onToggle={next=>setGroupOpen(current=>current.unassigned===next?current:{...current,unassigned:next})}>{unassigned.map(draft=><Fragment key={draft.draftId}>{!strategyArchived(draft.draftId)&&<DraftRow draft={draft} review={reviewMarks.label(draft.draftId)}
      active={draft.draftId===activeDraft} rename={draft.businessId?{editing:draftRename.editing===draft.draftId,value:draftRename.value,
       busy:draftRename.busy,onValue:draftRename.setValue,onStart:()=>draftRename.start(draft.draftId,shownBusinessName(draft.businessName,draft.createdAt)),
       onSave:()=>void draftRename.save(draft.businessId!),onCancel:draftRename.cancel}:undefined}
      menuOpen={menuId==='draft:'+draft.draftId} menuPosition={menuPosition} onCloseMenu={()=>setMenuId('')}
      onOpenMenu={event=>openRowMenu(event,'draft:'+draft.draftId)}
      onAttach={()=>setAttaching({draftId:draft.draftId,name:shownBusinessName(draft.businessName,draft.createdAt)+' · 定位分析'})}
      onDeleteConversation={(id,name)=>setDeletingConversation({id,name,related:[draft.draftId]})}
      onDeleteDraft={(id,name)=>startErasure('artifact',id,name+' · 稿件与成果',
       [draft.draftId,...(draft.topicSessions?.map(t=>t.sessionId)??(draft.topicSessionId?[draft.topicSessionId]:[]))])}/>}
      {!draft.topicSessions&&draft.topicSessionId&&<RailTopicsRow draftId={draft.draftId} note="对话" active={activeTopics===draft.draftId}/>}
      {chats.topics(draft).filter(inView).slice(0,6).map(chatRow)}
      {chats.topics(draft).filter(inView).length>6&&allLink('unlinked')}</Fragment>)}</RailGroup>}
     <QueryNotice error={library.error||drafts.error} loading={library.isPending||drafts.isPending} label="账号与资料" retry={()=>Promise.all([library.refetch(),drafts.refetch()])}/>
     {library.isSuccess&&drafts.isSuccess&&!library.error&&!drafts.error&&(!loose.length&&conversations.isSuccess&&
      (!archiveView&&!platforms.size&&!unassigned.length||
       archiveView&&!hasArchivedStrategy&&!unfiled.length&&![...accountRows.values()].some(rows=>rows.length)))&&
      <p className={styles.empty}>{archiveView?'暂无归档记录。':'完成定位并采用选题后，账号工作会出现在这里。'}</p>}
    </RailHistory>
    <RailNotices items={[flag.error&&{text:flag.error,role:'alert' as const},discussion.error&&{text:discussion.error,role:'alert' as const},uiError&&{text:uiError,role:'alert' as const},
     conversationRename.error&&{text:conversationRename.error,role:'alert' as const},draftRename.error&&{text:draftRename.error,role:'alert' as const},
     conversationErasure.notice&&{text:conversationErasure.notice.text,role:conversationErasure.notice.tone==='error'?'alert' as const:'status' as const}].filter(Boolean) as Array<{text:string;role:'alert'|'status'}>}/>
    <RailBottom creditsLabel={credits.reservedReportCredits
      ? <>可用 {shown.label}<br />报告专用 {credits.reservedReportCredits.toLocaleString('en-US')}</> : shown.label}
      creditsOpen={bottomPanel==='credits'} profileOpen={bottomPanel==='profile'}
     avatar={(shownName??profile.data?.email??'我').slice(0,1)} avatarUrl={profile.data?.avatar_url} name={shownName??profile.data?.email??'个人中心'}
     membership={membershipText(profile,undefined,'查看账户')}
     onFeedback={event=>{setFeedbackSent(false);openBottomPanel('feedback',event.currentTarget);}} onCredits={event=>openBottomPanel('credits',event.currentTarget)}
     onProfile={event=>openBottomPanel('profile',event.currentTarget)}/>
   </RailView>
   <section className={styles.center}>
   {right&&!phoneBar&&<button type="button" className={styles.mobileRightToggle} aria-label="展开右边栏" onClick={()=>{if(!rightOpen)onToggleRight?.();setMobileRight(true);}}><PanelRightClose size={18}/></button>}
   {/* A phone's conversation page fills the screen (Owner 2026-11-12, phone plan A, screen A3): its top row is the way back to the
       list of conversations. The button that opens the right panel stands at this row's right end (mobileRightToggle above). */}
   {!phoneTab&&<div className={phoneBar?`${styles.mobileBar} ${styles.mobileBarOwn}`:styles.mobileBar}><Link prefetch={false} href="/app/chats"
    aria-label={phoneBar?'返回对话列表':undefined}><ChevronLeft size={24} aria-hidden="true"/>{!phoneBar&&'对话'}</Link>{phoneBar}</div>}
    <GoldToolsContext.Provider value={gold}>
      {children}
    </GoldToolsContext.Provider>
   </section>
   {right&&rightOpen&&<aside className={styles.right} aria-label="当前成果"><div className={styles.rightToggle}><button aria-label="收起成果面板" onClick={()=>{if(window.matchMedia('(max-width:639px)').matches)setMobileRight(false);else onToggleRight?.();}}><PanelRightClose size={18}/></button></div>{right}</aside>}
  </div>
  {(bottomPanel==='credits'||bottomPanel==='profile')&&<>
    <button type="button" className={styles.popoverDismiss} aria-label="关闭侧栏弹出层" onClick={()=>setBottomPanel(null)} />
    <section role="dialog" aria-label={bottomPanel==='credits'?'积分详情':'个人资料与账户'} className={styles.bottomPopover}
      style={{left:popoverPosition.left,bottom:popoverPosition.bottom,maxHeight:popoverPosition.maxHeight}}>
    {bottomPanel==='credits'?<><div className={styles.creditSummary}><span className={styles.planBadge}>
      <Sparkles size={14} aria-hidden="true"/>{membershipText(profile,'基础套餐','会员账户')}</span><div className={styles.creditBalance}><div><p>
    {credits.reservedReportCredits ? '可用积分' : '剩余积分'}
    </p><strong>{credits.status==='ready'?credits.credits:credits.status==='loading'?
      <span className="skeleton" role="status" aria-busy="true" aria-label="积分读取中"
       style={{display:'inline-block',width:48,height:18,verticalAlign:'middle'}}/>:'暂不可用'}
      {credits.status==='ready'&&<span className={styles.creditUnit}>积分</span>}</strong></div>
      <span className={styles.balanceIcon} aria-hidden="true"><img src="/opc-reference/wallet-color.svg" alt=""/></span></div>
    {!!credits.reservedReportCredits && <p>报告专用 {credits.reservedReportCredits.toLocaleString('en-US')} 积分</p>}
    <small>积分明细与套餐信息可在账户查看。</small></div><div className={styles.popoverFoot}><p>需要更多积分？</p><Link href="/app/profile?tab=subscription" onClick={()=>setBottomPanel(null)}>查看套餐 →</Link></div></>:<><div className={styles.profileHead}><AccountAvatar className={styles.avatar} url={profile.data?.avatar_url} initial={(shownName??profile.data?.email??'我').slice(0,1)}/><span><strong>{shownName??profile.data?.email??'个人中心'}</strong><small>{profile.data?.email??''}</small></span></div><div className={styles.membership}><Link href="/app/profile" onClick={()=>setBottomPanel(null)}><span>{membershipText(profile)}</span><span className={styles.membershipLink}><span>账户与积分</span><span aria-hidden="true">→</span></span></Link></div><Link href="/app/profile" onClick={()=>setBottomPanel(null)}><UserRound size={17}/>个人中心</Link><Link href="/app" onClick={()=>setBottomPanel(null)}><Grid2X2 size={17}/>返回首页</Link><button type="button" disabled={loggingOut} onClick={signOut}><LogOut size={17}/>{loggingOut?'退出中…':'退出登录'}</button></>}</section></>}
  {bottomPanel==='feedback'&&<div className={styles.feedbackBackdrop} onMouseDown={event=>{if(event.target===event.currentTarget&&!createTicket.isPending)setBottomPanel(null);}}><section role="dialog" aria-modal="true" aria-label="在线反馈" className={styles.feedbackDialog}><header><h2>在线反馈</h2><button type="button" aria-label="关闭在线反馈" onClick={()=>setBottomPanel(null)}><X size={18}/></button></header>{feedbackSent?<div className={styles.feedbackBody}><p role="status">反馈已提交。你可以在我的工单查看后续进度。</p><Link href="/app/profile?tab=tickets">查看我的工单 →</Link></div>:<div className={styles.feedbackBody}><p>提交问题或建议，后续可在我的工单查看。</p><label>问题类型<select aria-label="问题类型" value={feedbackDraft.category} onChange={event=>updateFeedback({category:event.target.value})}><option value="technical_support">技术支持</option><option value="feature_request">功能建议</option><option value="bug_report">Bug 反馈</option><option value="account_issue">账户问题</option><option value="other">其他</option></select></label><label>工单标题<input aria-label="工单标题" maxLength={80} value={feedbackDraft.title} onChange={event=>updateFeedback({title:event.target.value})}/></label><label>问题描述<textarea aria-label="问题描述" maxLength={2000} value={feedbackDraft.description} onChange={event=>updateFeedback({description:event.target.value})}/></label>{feedbackError&&<p role="alert" className={styles.feedbackError}>{feedbackError}</p>}<footer><Link href="/app/profile?tab=tickets">我的工单</Link><button type="button" disabled={createTicket.isPending} onClick={submitFeedback}>{createTicket.isPending?'提交中…':'提交反馈'}</button></footer></div>}</section></div>}
  {strategyAccount?.strategyDraftId&&strategyAccount.sourceVersionId&&<StrategyOverviewDialog account={{projectId:strategyAccount.projectId,platform:strategyAccount.platform,account:strategyAccount.displayName??strategyAccount.account,strategyDraftId:strategyAccount.strategyDraftId,pendingStrategyDraftId:strategyAccount.pendingStrategyDraftId,sourceVersionId:strategyAccount.sourceVersionId,currentVersion:strategyAccount.sourceVersion??undefined,profile:strategyAccount.profile}} onSaved={async()=>{const fresh=await library.refetch();const updated=((fresh.data?.businesses??[]) as Business[]).flatMap(business=>business.accounts).find(account=>account.projectId===strategyAccount.projectId);if(updated)setStrategyAccount(updated);}} onClose={()=>setStrategyAccount(null)}/>}
 {deletingConversation&&<ConversationDeleteDialog key={deletingConversation.id} sessionId={deletingConversation.id}
  related={deletingConversation.related} name={deletingConversation.name}
  onArchive={()=>{
   const {id,work}=deletingConversation;setDeletingConversation(null);
   if(work){if(!work.archived)void changeRecord(work,'archive');return;}
   void flag.archive(id);
  }}
  onCancel={()=>setDeletingConversation(null)}
  onConfirm={choice=>{const {id,related}=deletingConversation;setDeletingConversation(null);void conversationErasure.erase(id,related,choice);}}/>}
 {attaching&&<AttachAccountDialog draftId={attaching.draftId} name={attaching.name} onCancel={()=>setAttaching(null)}
  onDone={()=>{setAttaching(null);void Promise.all([library.refetch(),drafts.refetch()]);}}/>}
 {erasing&&<ContentErasureDialog target={erasing.target} name={erasing.name} relatedIds={erasing.related}
  onClose={finished=>{const target=erasing.target;setErasing(null);if(finished)leaveErased(target);}}/>}
  {goldTools.dialogs}
  {phoneTab&&<PhoneTabs on={phoneTab}/>}
 </div></FreeChatContext.Provider>;
}
