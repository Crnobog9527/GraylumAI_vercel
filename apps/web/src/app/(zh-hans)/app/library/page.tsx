'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { PageSkeleton } from '@/components/ui/page-skeleton';
import { toast } from 'sonner';
import { Search } from 'lucide-react';
import { trpc } from '@/trpc/client';
import { QueryNotice } from '@/components/opc/query-notice';
import { WorkspaceFrame } from '@/components/opc/workspace-frame';

import { useVersionMarks, VersionMark } from '@/components/fusion-review/VersionMark';
// The data review's name table (小红书, 抖音, TikTok …): a platform is stored by its code and shown by its name.
import { platformName } from '@/components/publish-monitor/labels';
import { useScanRecognition } from '@/hooks/use-scan-recognition';
import { libraryTabFromParam, libraryTabParam, type LibraryTab } from './library-tab';
import { LibraryDirectory } from './library-directory';
import styles from './library.module.css';
import { statusOf } from '@/trpc/read-retry';
import { WorkspaceReturn } from './workspace-return';
import { previousWorkspace } from '@/components/workspace-v3/library-route';
import { WORKSPACE_PATH } from '@/components/workspace-v3/workspace-url';
import {workWriteRefusal,opcRejectedCopy,opcUnconfirmedCopy} from '@/lib/opc-error-copy';
import { accountHasContent, liveWorkReturn } from '@/lib/live-positioning';
import { isNewUser } from '@/lib/confirmed-positioning';

const StrategyOverviewDialog = dynamic(() => import('@/components/opc/strategy-overview-dialog').then(m => m.StrategyOverviewDialog));

const panelLoading = () => <PageSkeleton compact />;
const MyDocuments = dynamic(() => import('@/components/library/my-documents').then(m => m.MyDocuments), { loading: panelLoading });
const MyVoice = dynamic(() => import('@/components/voice/my-voice').then(m => m.MyVoice), { loading: panelLoading });
const LibraryEvidence = dynamic(() => import('@/components/research/library-evidence').then(m => m.LibraryEvidence), { loading: panelLoading });
const ContentEditor = dynamic(() => import('@/components/opc/content-editor').then(m => m.ContentEditor), { loading: panelLoading });
const PublishEntry = dynamic(() => import('../publish-monitor/publish/publish-entry').then(m => m.PublishEntry), { loading: panelLoading });
const VersionCompare = dynamic(() => import('@/components/opc/version-compare').then(m => m.VersionCompare), { loading: panelLoading });

const INTRO:Record<LibraryTab,string>={directory:'',documents:'上传和管理你自己写的文章和参考资料。',
 voice:'让 AI 教练学会你的说话习惯，写出来的稿子像你本人。',
 topics:'按平台和账号查看已采用选题、稿件和当前定位。',evidence:'AI 教练在对话里查过的公开数据和来源。'};

type ContentVersion={id:string;title?:string|null;kind:'brief'|'script'|'storyboard'|'editing';version:number;status:'draft'|'final';body:string|null;contentAvailable:boolean;sourceContentId:string|null;executionId:string|null;requestId:string;createdAt:string};
type Item={deleted?:boolean;archived?:boolean;contentType?:string;workItemId:string;title:string;brief:string|null;day:string;createdAt?:string;lastActivityAt?:string;revision:number;sessionId:string;sourceAvailable:boolean;content:ContentVersion[];publication?:{revision:number;plannedDate:string|null;status:'unpublished'|'published';publishedDate:string|null;publishedVersion:number|null}};
type Account={projectId:string;platform:string;account:string;displayName?:string;strategyDraftId?:string|null;pendingStrategyDraftId?:string|null;sourceVersionId?:string|null;sourceVersion?:number|null;profile?:Record<string,{label?:string;value?:string;status?:string}>|null;stage:'unknown'|'starting'|'growing'|'mature';revision:number;items:Item[]};
export type Business={businessId:string;name:string;revision:number;sourceAvailable:boolean;accounts:Account[]};
type ViewState={search:string;selectedProject:string;scrollTop:number;statusFilter?:'all'|'new'|'draft'|'final'|'published';sortOrder?:'updated'|'created'|'scheduled';page?:number};
const typeLabel:Record<string,string>={unknown:'类型待确认',article:'文章',image_text:'图文',video:'视频'};
const stageLabel={unknown:'阶段待确认',starting:'起步期',growing:'发展期',mature:'成熟期'} as const;

function revealPublicationError(node:HTMLParagraphElement|null){
 node?.scrollIntoView({block:'nearest',behavior:'instant'});
}

function ItemCard({item,account,onSaved,focused}:{item:Item;account:Account;onSaved:()=>Promise<unknown>;focused:boolean}){
 const [open,setOpen]=useState(false),[mode,setMode]=useState<'overview'|'content'|'topic'>('overview'),[history,setHistory]=useState(false);
 const currentMode=useRef(mode);currentMode.current=mode;
 const [notice,setNotice]=useState('');
 const [topicError,setTopicError]=useState(''),[finalError,setFinalError]=useState(''),[publicationError,setPublicationError]=useState('');
 const [topicRecovery,setTopicRecovery]=useState(false),[finalRecovery,setFinalRecovery]=useState(false);
 const [publicationRecovery,setPublicationRecovery]=useState(false);
 // A pristine form reads directly from the query. The first edit pins all fields
 // and their revision together, even when the query replaces a cached item.
 const publication={
  revision:item.publication?.revision??1, plannedDate:item.publication?.plannedDate??'',
  publicationStatus:item.publication?.status??'unpublished', publishedDate:item.publication?.publishedDate??'',
 };
 const metadata={revision:item.revision,contentType:item.contentType??'unknown',title:item.title,brief:item.brief??'',day:item.day};
 const [publicationDraft,setPublicationDraft]=useState<typeof publication|null>(null);
 const [metadataDraft,setMetadataDraft]=useState<typeof metadata|null>(null);
 const pub=publicationDraft??publication, topic=metadataDraft??metadata;
 const {plannedDate,publicationStatus,publishedDate}=pub;
 const {contentType,revision,title,brief,day}=topic;
 const publicationConflict=!publicationRecovery && pub.revision!==publication.revision;
 const topicConflict=!topicRecovery && revision!==item.revision;
 // Keep retries manual even if connectivity changes between the check and mutateAsync.
 const edit=trpc.opc.editLibrary.useMutation({networkMode:'always'});
 const finalize=trpc.opc.saveContentManual.useMutation({networkMode:'always'});
 const publicationEdit=trpc.opc.publicationUiChange.useMutation({networkMode:'always'});
 const pending=topicRecovery||finalRecovery||publicationEdit.isPending;
 const kind=item.contentType==='video'?'script':'brief';
 const versions=useMemo(()=>item.content.filter(version=>version.kind===kind).sort((a,b)=>b.version-a.version),[item.content,kind]);
 const latest=versions[0];
 const editKey='opc-library-edit:'+item.workItemId,finalKey='opc-library-final:'+item.workItemId;
 const publicationKey='opc-publication:'+item.workItemId;
 useEffect(()=>{
  const editRequest=localStorage.getItem(editKey),publicationRequest=sessionStorage.getItem(publicationKey);
  setTopicRecovery(Boolean(editRequest));
  setFinalRecovery(Boolean(localStorage.getItem(finalKey)));
  setPublicationRecovery(Boolean(publicationRequest));
  // Show what the existing retry will actually send, even after a remount.
  if(editRequest){
   try{
    const {patch,expectedRevision}=JSON.parse(editRequest);
    setMetadataDraft({...patch,revision:expectedRevision});
   }catch{setTopicError('无法读取本机保留的选题，请先核对已保存的内容。');}
  }
  if(publicationRequest){
   try{
    const {plannedDate,status,publishedDate,expectedRevision}=JSON.parse(publicationRequest);
    setPublicationDraft({plannedDate:plannedDate??'',publicationStatus:status,publishedDate:publishedDate??'',revision:expectedRevision});
   }catch{setPublicationError('无法读取本机保留的发布信息，请先核对已保存的内容。');}
  }
 },[editKey,finalKey,publicationKey]);
 useEffect(()=>{if(focused){document.getElementById('item-'+item.workItemId)?.scrollIntoView({block:'center'});setOpen(true);}},[focused,item.workItemId]);
 useEffect(()=>{if(!open)return;function escape(event:KeyboardEvent){if(event.key==='Escape'&&!pending&&!history&&!document.querySelector('[role="dialog"][aria-label="编辑标题与正文"], [role="dialog"][aria-label="历史版本"]')){setOpen(false);setMode('overview');}}window.addEventListener('keydown',escape);return()=>window.removeEventListener('keydown',escape);},[open,pending,history]);
 function finalized(){setOpen(false);setMode('overview');toast.success('正文稿件已定稿');}
 function beginMetadata(){if(!topicRecovery)setTopicError('');setNotice('');setMode('topic');}
 // A second click can arrive before the mutation disables its button. Do not queue it
 // behind the first request: by then the saved request id may have been cleared.
 const saving=useRef(new Set<string>());
 async function saveOnce(key:string,send:()=>Promise<void>){
  if(saving.current.has(key))return;
  saving.current.add(key);
  try{await navigator.locks.request(key,send);}
  finally{saving.current.delete(key);}
 }
 async function saveMetadata(){
  if(topicConflict)return;
  setTopicError('');
  try{await saveOnce(editKey,async()=>{
   const raw=localStorage.getItem(editKey);
   const frozen=raw?JSON.parse(raw):{requestId:crypto.randomUUID(),target:'item' as const,targetId:item.workItemId,
    expectedRevision:revision,patch:{title:title.trim(),brief:brief.trim(),day,contentType}};
   localStorage.setItem(editKey,JSON.stringify(frozen));setTopicRecovery(true);
   if(!navigator.onLine){
    setTopicError('网络已断开，还不确定有没有保存成功。你的修改已保留，请联网后点「恢复原保存」。');
    return;
   }
   await edit.mutateAsync(frozen);
   localStorage.removeItem(editKey);
   await onSaved();
   setMetadataDraft(null);setTopicRecovery(false);setNotice('选题方向已保存');setMode('content');
  });}catch(cause){
   const code=workWriteRefusal(cause);
   if(code){localStorage.removeItem(editKey);setTopicRecovery(false);await onSaved();setTopicError(opcRejectedCopy(code,'topic'));}
   else setTopicError(opcUnconfirmedCopy('topic','恢复原保存'));
  }
 }
 async function finalizeLatest(){
  if(!latest||!item.sourceAvailable)return;
  const draftKey='opc-content-draft:'+item.workItemId;
  // A final saved without typing has a pending editor request but no local draft.
  const saveKey='opc-content-save:'+item.workItemId;
  if(localStorage.getItem(saveKey+':'+kind)||localStorage.getItem(saveKey)){
   setFinalError('稿件编辑里还有一次保存未确认，请先进入稿件编辑恢复原操作。');
   return;
  }
  if(localStorage.getItem(draftKey+':'+kind)||localStorage.getItem(draftKey)){
   setFinalError('有未保存编辑。请先进入稿件编辑，确认内容后再定稿。');
   return;
  }
  setFinalError('');
  try{
   await saveOnce(finalKey,async()=>{
    const raw=localStorage.getItem(finalKey);
    const frozen=raw?JSON.parse(raw):{workItemId:item.workItemId,requestId:crypto.randomUUID(),expectedVersion:latest.version,
     sourceContentId:latest.id,kind,status:'final' as const,title:latest.title||item.title,body:latest.body??''};
    localStorage.setItem(finalKey,JSON.stringify(frozen));
    setFinalRecovery(true);
    if(!navigator.onLine){
     setFinalError('网络已断开，稿件已保留。请联网后点「恢复原定稿」。');
     return;
    }
    await finalize.mutateAsync(frozen);
    localStorage.removeItem(finalKey);
    setFinalRecovery(false);
    await onSaved();
    if(currentMode.current==='overview'&&!localStorage.getItem(draftKey+':'+kind))finalized();
    else toast.success('正文稿件已定稿，后续编辑已保留');
   });
  }catch(cause){
   const code=workWriteRefusal(cause);
   if(code){
    localStorage.removeItem(finalKey);
    setFinalRecovery(false);
    await onSaved();
    setFinalError(opcRejectedCopy(code,'finalize'));
   }else setFinalError(opcUnconfirmedCopy('finalize','恢复原定稿'));
  }
 }
 async function savePublication(){
  if(publicationConflict)return;
  setPublicationError('');
  try{await saveOnce(publicationKey,async()=>{
   const raw=sessionStorage.getItem(publicationKey);
   if(!raw && publicationStatus==='published'){
    if(!publishedDate||!versions.some(version=>version.status==='final')){setPublicationError('请先将稿件定稿，并填写实际发布日期。');return;}
    if(publishedDate>new Date().toLocaleDateString('sv-SE')){setPublicationError('实际发布日期不能晚于今天，未来安排请填写预计发布日期。');return;}
   }
   const frozen=raw?JSON.parse(raw):{workItemId:item.workItemId,requestId:crypto.randomUUID(),expectedRevision:pub.revision,
    plannedDate:plannedDate||null,status:publicationStatus,publishedDate:publicationStatus==='published'?publishedDate:null};
   sessionStorage.setItem(publicationKey,JSON.stringify(frozen));
   setPublicationRecovery(true);
   if(!navigator.onLine){
    setPublicationError('网络已断开，发布信息已保留。请联网后点「恢复原保存」。');
    return;
   }
   await publicationEdit.mutateAsync(frozen);
   sessionStorage.removeItem(publicationKey);
   await onSaved();
   setPublicationDraft(null);setPublicationRecovery(false);
  });}
  catch(cause){
   const code=workWriteRefusal(cause);
   if(code){
    sessionStorage.removeItem(publicationKey);
    setPublicationRecovery(false);
    await onSaved();
    setPublicationError(opcRejectedCopy(code,'publication'));
   }else setPublicationError(opcUnconfirmedCopy('publication','恢复原保存'));
  }
 }
 return <article id={'item-'+item.workItemId} className={styles.item}>
  <button className={styles.itemOpen} onClick={()=>{setOpen(true);setMode('overview');setNotice('');}}><span><strong>{item.title}</strong><small>{typeLabel[item.contentType??'unknown']}</small></span><span>{platformName(account.platform)}<small>{(account.displayName??account.account)}</small></span><span>{latest?`v${latest.version} ${latest.status==='final'?'已定稿':'草稿'}`:'待创作'}</span><span>{item.publication?.status==='published'?<>已发布<small>{item.publication.publishedDate} · v{item.publication.publishedVersion}<br/>手动登记</small></>:'未发布'}</span><span>{item.createdAt?new Date(item.createdAt).toLocaleDateString('sv-SE'):'—'}</span><span>{item.publication?.plannedDate??'未安排'}</span></button>
  {open&&<div className={styles.backdrop} onMouseDown={event=>{if(event.target===event.currentTarget&&!pending)setOpen(false);}}><div role="dialog" aria-modal="true" aria-label="选题详情" className={styles.dialog}>
   <header className={styles.dialogHead}><h2>选题详情</h2><button aria-label="关闭窗口" disabled={pending} onClick={()=>setOpen(false)}>×</button></header>
   {mode==='overview'&&<div className={styles.dialogBody}>{notice&&<p role="status" className={styles.success}>{notice}</p>}<div className={styles.detailIntro}><h3>{item.title}</h3><p>{platformName(account.platform)} · {(account.displayName??account.account)} · {typeLabel[item.contentType??'unknown']} · {latest?`v${latest.version} ${latest.status==='final'?'已定稿':'草稿'}`:'待起草'}</p></div><section><div className={styles.sectionTitle}><h4>正文稿件</h4><span>创建于 {item.createdAt?new Date(item.createdAt).toLocaleDateString('sv-SE').replaceAll('-','/'):'—'}{item.publication?.publishedVersion?` · 发布记录关联 v${item.publication.publishedVersion}`:''}</span></div><p className={styles.preview}>{latest?(latest.contentAvailable?latest.body:'该版本来源已不可用，正文暂不展示。'):'还没有正文稿件。'}</p><div className={styles.actionRow}><button disabled={!item.sourceAvailable} onClick={()=>setMode('content')}>编辑稿件</button><button onClick={()=>setHistory(true)}>稿件历史</button><Link href={'/app/runtime?session='+item.sessionId}>继续讨论</Link><button disabled={!latest||!item.sourceAvailable||(!finalRecovery&&latest.status==='final')||finalize.isPending} onClick={finalizeLatest}>{finalRecovery?'恢复原定稿':'确认定稿当前稿件'}</button></div>
    {finalError&&<p role="alert" className={styles.error}>{finalError}</p>}
   </section><section><h4>发布安排</h4><div className={styles.publicationForm}><div className={styles.publicationFields}><label>预计发布日期<input aria-label="预计发布日期" disabled={publicationRecovery} type="date" value={plannedDate} onChange={event=>setPublicationDraft({...pub,plannedDate:event.target.value})}/></label><label>发布状态<select aria-label="发布状态" disabled={publicationRecovery} value={publicationStatus} onChange={event=>setPublicationDraft({...pub,publicationStatus:event.target.value as 'unpublished'|'published'})}><option value="unpublished">未发布</option><option value="published">已发布（手动登记）</option></select></label></div>{publicationStatus==='published'&&<div className={styles.publicationActual}><p>{item.publication?.publishedVersion?`登记的是定稿版本 v${item.publication.publishedVersion}`:'登记的是最新一版定稿'}，这里只做记录，不会替你发布到平台。</p><label>实际发布日期<input aria-label="实际发布日期" disabled={publicationRecovery} type="date" value={publishedDate} onChange={event=>setPublicationDraft({...pub,publishedDate:event.target.value})}/></label></div>}{publicationConflict&&<p role="alert" className={styles.error}>发布信息已有新版本。已保留你的输入，载入后将替换当前输入。<button type="button" onClick={()=>{setPublicationDraft(null);setPublicationError('');}}>载入最新版本</button></p>}
    <button type="button" disabled={publicationConflict||publicationEdit.isPending||!item.sourceAvailable} onClick={savePublication}>{publicationRecovery?'恢复原保存':'保存发布信息'}</button>
    {publicationError&&<p ref={revealPublicationError} role="alert" className={styles.error}>{publicationError}</p>}
    </div><PublishEntry workItemId={item.workItemId} finalized={versions.some(version=>version.status==='final')}/></section></div>}
   {mode==='content'&&<div className={styles.contentEditor}><button className={styles.back} onClick={()=>setMode('overview')}>← 返回详情</button><button type="button" className={styles.topicOverview} onClick={beginMetadata}><span><strong>选题方向</strong><small>{item.title} · {typeLabel[item.contentType??'unknown']}</small><small>{item.brief||'暂无选题简报'}</small></span><span>查看与修改 →</span></button>{notice&&<p role="status" className={styles.success}>{notice}</p>}<ContentEditor item={{...item,platform:account.platform,account:(account.displayName??account.account)}} onSaved={onSaved} onFinalized={finalized}/></div>}
   {mode==='topic'&&<div className={styles.topicPage}><button className={styles.back} onClick={()=>setMode('content')}>← 返回稿件</button><div className={styles.metaForm}><h3>选题方向</h3><p className={styles.muted}>这是一句话的创作方向，不是正文。修改后不会改写已有稿件。</p><label>内容类型<select aria-label="内容类型" disabled={topicRecovery||edit.isPending||item.content.length>0||item.publication?.status==='published'} value={contentType} onChange={event=>setMetadataDraft({...topic,contentType:event.target.value})}>{Object.entries(typeLabel).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label><label>方向名称<input aria-label="方向名称" disabled={topicRecovery||edit.isPending} value={title} maxLength={160} onChange={event=>setMetadataDraft({...topic,title:event.target.value})}/></label><label>选题简报<textarea aria-label="选题简报" disabled={topicRecovery||edit.isPending} value={brief} maxLength={2000} onChange={event=>setMetadataDraft({...topic,brief:event.target.value})}/></label><label>时间节点<input aria-label="时间节点" disabled={topicRecovery||edit.isPending} type="date" value={day} onChange={event=>setMetadataDraft({...topic,day:event.target.value})}/></label>{topicError&&<p role="alert" className={styles.error}>{topicError}</p>}{topicConflict&&<p role="alert" className={styles.error}>选题已有新版本。已保留你的输入，载入后将替换当前输入。<button type="button" onClick={()=>{setMetadataDraft(null);setTopicError('');}}>载入最新版本</button></p>}
    <button className={styles.saveTopic} disabled={topicConflict||edit.isPending||(!topicRecovery&&(!title.trim()||!brief.trim()||!day))} onClick={saveMetadata}>{topicRecovery?'恢复原保存':'保存选题方向'}</button></div></div>}
  </div></div>}
  {history&&<VersionCompare versions={versions} onClose={()=>setHistory(false)}/>}
 </article>;
}

export default function LibraryPage(){
 const [tab,setTab]=useState<LibraryTab>('topics');
 // Once opened, 我的文档 stays mounted (hidden) so switching tabs never drops an upload or its recovery state.
 const [documentsOpened,setDocumentsOpened]=useState(false);
 // Scanned pages resume on every library visit (LIB-2d), not only once 我的文档 is opened.
 const scan=useScanRecognition();
 useEffect(()=>{const next=libraryTabFromParam(new URL(location.href).searchParams.get('tab'));
  if(next!=='topics'){setTab(next);if(next==='documents')setDocumentsOpened(true);}},[]);
 function chooseTab(next:LibraryTab){
  setTab(next);if(next==='documents')setDocumentsOpened(true);const url=new URL(location.href);
  const param=next==='topics'&&workspaceTarget?'topics':libraryTabParam(next);if(param)url.searchParams.set('tab',param);else url.searchParams.delete('tab');
  history.replaceState(history.state,'',url);
 }
 const [search,setSearch]=useState(''),[selectedProject,setSelectedProject]=useState(''),[statusFilter,setStatusFilter]=useState<'all'|'new'|'draft'|'final'|'published'>('all'),[sortOrder,setSortOrder]=useState<'updated'|'created'|'scheduled'>('updated'),[page,setPage]=useState(1),[error,setError]=useState(''),[returnHref,setReturnHref]=useState('/app/positioning'),[focusedItemId,setFocusedItemId]=useState(''),[hydrated,setHydrated]=useState(false);
 const [strategyAccount,setStrategyAccount]=useState<(Account&{currentVersion?:number;profile?:Record<string,{label?:string;value?:string;status?:string}>|null})|null>(null);
 const [workspaceTarget,setWorkspaceTarget]=useState<{target:string;previous:string|null}|null>(null);
 const scroll=useRef(0),contentRef=useRef<HTMLDivElement>(null);
 useEffect(()=>{const params=new URL(location.href).searchParams;const from=params.get('returnTo');
  const previous = !params.size || from===WORKSPACE_PATH ? previousWorkspace() : null;
  if (from && params.getAll('returnTo').length===1 && (from===WORKSPACE_PATH || from.startsWith(WORKSPACE_PATH+'?'))) {
   if(!params.has('tab')&&!params.has('item'))setTab('directory');
   setWorkspaceTarget({target:from,previous});
  } else if (!params.size && previous) {
   setTab('directory');
   setWorkspaceTarget({target:WORKSPACE_PATH,previous});
  }
  const target=from??sessionStorage.getItem('opc-work-return')??'';
  const oldSession=params.get('return')??'';
  const safe=/^\/app\/(runtime\?session=[0-9a-f-]{36}|positioning\/[0-9a-f-]{36}(\/topics)?)([&#?].*)?$/i.test(target)?target:
   oldSession&&/^[0-9a-f-]{36}$/i.test(oldSession)?'/app/runtime?session='+oldSession:'/app/positioning';
  setReturnHref(safe);
  setFocusedItemId(params.get('item')??'');
  try {
   const value=JSON.parse(sessionStorage.getItem('opc-library-view')??'null') as ViewState|null;
   if(value){
    setSearch(value.search);
    setSelectedProject(value.selectedProject);
    if(value.statusFilter)setStatusFilter(value.statusFilter);
    if(value.sortOrder&&['updated','created','scheduled'].includes(value.sortOrder))setSortOrder(value.sortOrder);
    if(value.page)setPage(value.page);
    scroll.current=value.scrollTop;
   }
  } catch { /* Ignore a stale view preference, not the library data. */ }
  setHydrated(true);
 },[]);
 useEffect(()=>{if(hydrated)sessionStorage.setItem('opc-library-view',JSON.stringify({search,selectedProject,statusFilter,sortOrder,page,scrollTop:scroll.current}));},[hydrated,search,selectedProject,statusFilter,sortOrder,page]);
 const library=trpc.opc.library.useQuery({search:'',from:null,to:null},{refetchOnMount:'always'});
 useEffect(()=>{if(library.data&&contentRef.current&&scroll.current){contentRef.current.scrollTop=scroll.current;}},[library.data]);
 const edit=trpc.opc.editLibrary.useMutation();
 async function updateStage(account:Account,stage:Account['stage']){setError('');try{await edit.mutateAsync({requestId:crypto.randomUUID(),target:'account',targetId:account.projectId,expectedRevision:account.revision,patch:{stage}});await library.refetch();}catch{setError('账号阶段已有新版本。已停止覆盖，请刷新后重试。');}}
 const libraryReady=library.isSuccess&&!library.error;
 const count=(value:number)=>libraryReady?value:'—';
 const refused=[401,403,404].includes(statusOf(library.error)??0);
 const businesses=refused?undefined:library.data?.businesses as Business[] | undefined;
 // An account with nothing left under it (its positioning deleted, no work) is not listed (live-positioning.ts).
 const accounts=useMemo(()=>(businesses??[]).flatMap(business=>business.accounts).filter(accountHasContent),[businesses]);
 // "返回当前工作" never leads to a positioning the user no longer has; with no work to return to it offers to start one.
 const drafts=trpc.opc.list.useQuery(),back=liveWorkReturn(returnHref,drafts)??'/app/positioning',startNew=back==='/app/positioning'&&isNewUser(drafts);
 const selectedAccount=accounts.find(account=>account.projectId===selectedProject);
 const scopeAccounts=selectedAccount?[selectedAccount]:accounts;
 // Report version marks (已评审 / 衍生) of every card in one call (Owner 2026-10-20).
 const versionMarks=useVersionMarks(scopeAccounts.map(account=>account.strategyDraftId));
 const topics=useMemo(()=>{
  const rows: Array<{account:Account;item:Item;latest:ContentVersion|undefined}>=[];
  const counts={all:0,new:0,draft:0,final:0,published:0};
  if(tab==='topics'){
   for(const account of accounts){
    if(selectedProject && account.projectId!==selectedProject)continue;
    for(const item of account.items){
     const kind=item.contentType==='video'?'script':'brief';
     let latest:ContentVersion|undefined;
     for(const version of item.content){
      if(version.kind===kind && (!latest || version.version>latest.version))latest=version;
     }
     rows.push({account,item,latest});
     counts.all++;
     counts[latest?.status??'new']++;
     if(item.publication?.status==='published')counts.published++;
    }
   }
  }
  return {rows,counts};
 },[accounts,selectedProject,tab]);
 const sorted=useMemo(()=>{
  const date=(item:Item)=>sortOrder==='scheduled'?(item.publication?.plannedDate??'9999'):
   sortOrder==='created'?(item.createdAt??''):(item.lastActivityAt??item.createdAt??'');
  return [...topics.rows].sort((a,b)=>sortOrder==='scheduled'?date(a.item).localeCompare(date(b.item)):date(b.item).localeCompare(date(a.item)));
 },[topics,sortOrder]);
 const rows=useMemo(()=>{
  const term=search.trim().toLocaleLowerCase();
  return sorted.filter(({account,item,latest})=>{
   if(statusFilter==='published' && item.publication?.status!=='published')return false;
   if(statusFilter!=='all' && statusFilter!=='published' && statusFilter!==(latest?.status??'new'))return false;
   return !term || [item.title,item.brief,account.platform,platformName(account.platform),account.displayName,account.account]
    .some(value=>value?.toLocaleLowerCase().includes(term));
  });
 },[sorted,search,statusFilter]);
 const pages=Math.max(1,Math.ceil(rows.length/15));const currentPage=Math.min(page,pages);const pagedRows=rows.slice((currentPage-1)*15,currentPage*15);
 return <WorkspaceFrame area="library" idleMenuReady={tab === 'topics' && libraryReady}><main className={styles.page}>
  {workspaceTarget ? <WorkspaceReturn {...workspaceTarget} /> :
  <header className={styles.header}><h1>资料库</h1>{startNew?<Link href="/app/positioning">还没有进行中的工作，开始定位 →</Link>
   :<Link aria-label="返回当前工作" href={back}>返回当前工作 →</Link>}</header>}
  {tab==='directory' ? <>
   <QueryNotice error={library.error} loading={library.isPending} label="资料库" retry={()=>library.refetch()}/>
   <LibraryDirectory businesses={businesses??[]} choose={chooseTab} target={workspaceTarget?.target}
     worksPending={library.isPending} worksFailed={!!library.error && !businesses}
     report={account=>setStrategyAccount({...account,currentVersion:account.sourceVersion??undefined})}/>
  </> : <nav className={styles.tabs} role="tablist" aria-label="资料库分类">
   <button type="button" role="tab" aria-selected={false} onClick={()=>chooseTab('directory')}>全部资料</button>
   <button type="button" role="tab" aria-selected={tab==='topics'} onClick={()=>chooseTab('topics')}>选题与稿件</button>
   <button type="button" role="tab" aria-selected={tab==='documents'} onClick={()=>chooseTab('documents')}>我的文档</button>
   <button type="button" role="tab" aria-selected={tab==='voice'} onClick={()=>chooseTab('voice')}>我的文风</button>
   <button type="button" role="tab" aria-selected={tab==='evidence'} onClick={()=>chooseTab('evidence')}>搜索记录</button>
  </nav>}
  {tab!=='directory'&&<p className={styles.intro}>{INTRO[tab]}</p>}
  {tab==='evidence'&&<div className={styles.evidencePane}><LibraryEvidence/></div>}
  {tab==='voice'&&<MyVoice onOpenDocuments={()=>chooseTab('documents')}/>}
  {documentsOpened&&<div className={styles.documentsPane} hidden={tab!=='documents'}>
   <MyDocuments scan={scan}/></div>}{tab==='topics'&&<div className={styles.catalog}>
   <nav className={styles.catalogNav} aria-label="资料库平台与账号"><button type="button" aria-current={!selectedProject?'page':undefined} onClick={()=>{setSelectedProject('');setPage(1);}}>全部选题 <span>{count(accounts.reduce((n,a)=>n+a.items.length,0))}</span></button>{[...new Set(accounts.map(account=>account.platform))].map(platform=><div key={platform} className={styles.platform}><strong>{platformName(platform)}<span>{count(accounts.filter(account=>account.platform===platform).reduce((n,a)=>n+a.items.length,0))}</span></strong>{accounts.filter(account=>account.platform===platform).map(account=><button key={account.projectId} type="button" aria-current={selectedProject===account.projectId?'page':undefined} onClick={()=>{setSelectedProject(account.projectId);setPage(1);}}>{(account.displayName??account.account)}<span>{count(account.items.length)}</span></button>)}</div>)}</nav>
   <div ref={contentRef} className={styles.catalogContent} onScroll={event=>{scroll.current=event.currentTarget.scrollTop;if(hydrated)sessionStorage.setItem('opc-library-view',JSON.stringify({search,selectedProject,statusFilter,sortOrder,page,scrollTop:scroll.current}));}}>
    <div className={styles.scopeHead}><div><h2>{selectedAccount?platformName(selectedAccount.platform)+' · '+(selectedAccount.displayName??selectedAccount.account):'全部选题'}</h2><p>{count(rows.length)} 个选题 · {count(selectedAccount?1:accounts.length)} 个账号{selectedAccount?' · '+stageLabel[selectedAccount.stage]:''}</p></div>{selectedAccount&&<div className={styles.scopeActions}><PositionAction account={selectedAccount} open={()=>setStrategyAccount({...selectedAccount,currentVersion:selectedAccount.sourceVersion??undefined})}/><Link href={'/app/positioning?account='+selectedAccount.projectId}>新建对话</Link><select aria-label={'当前阶段 '+(selectedAccount.displayName??selectedAccount.account)} value={selectedAccount.stage} onChange={event=>updateStage(selectedAccount,event.target.value as Account['stage'])}>{Object.entries(stageLabel).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></div>}</div>
    {libraryReady&&!!scopeAccounts.length&&<section className={styles.strategyOverview}><div className={styles.strategyCaption}><h3>定位概览</h3><p>先看摘要，点击查看完整定位</p></div><div className={styles.strategyCards}>{scopeAccounts.map(account=>account.strategyDraftId?<button type="button" key={account.projectId} onClick={()=>setStrategyAccount({...account,currentVersion:account.sourceVersion??undefined})}><strong>{platformName(account.platform)} · {(account.displayName??account.account)}</strong><small>{account.sourceVersion?`正式 v${account.sourceVersion}`:'进行中'} · {stageLabel[account.stage]} <VersionMark inert mark={account.sourceVersionId?versionMarks[account.sourceVersionId]:null}/></small><span>查看详情 →</span></button>:<div key={account.projectId} className={styles.strategyMissing}><strong>{platformName(account.platform)} · {(account.displayName??account.account)}</strong><small>尚无可用定位策略</small></div>)}</div></section>}
    <div className={styles.filterCaption}><span>查找选题</span><span>排序</span></div>
    <div className={styles.filters}><label><Search size={17}/><input aria-label="查找选题" value={search} onChange={event=>{setSearch(event.target.value);setPage(1);}} placeholder="搜索标题、平台或账号"/></label><select aria-label="排序" value={sortOrder} onChange={event=>{setSortOrder(event.target.value as 'updated'|'created'|'scheduled');setPage(1);}}><option value="updated">最近更新</option><option value="created">创建日期</option><option value="scheduled">预计发布日期</option></select></div>
    <div className={styles.statusTabs} role="group" aria-label="筛选选题">{([['all','全部'],['new','待创作'],['draft','草稿'],['final','已定稿'],['published','已发布']] as const).map(([key,label])=><button key={key} aria-pressed={statusFilter===key} onClick={()=>{setStatusFilter(key);setPage(1);}}>{label} <span>{count(topics.counts[key])}</span></button>)}</div>
    <QueryNotice error={library.error} loading={library.isPending} label="资料库" retry={()=>library.refetch()}/>
    <div className={styles.tableHead}><span>选题 / 稿件</span><span>平台 · 账号</span><span>稿件状态</span><span>发布状态</span><span>创建日期</span><span>预计发布</span></div>
    <div className={styles.items}>{pagedRows.map(({account,item})=><ItemCard key={item.workItemId} item={item} account={account} focused={focusedItemId===item.workItemId} onSaved={()=>library.refetch()}/>)}</div>
    {libraryReady&&!rows.length&&<p className={styles.empty}>{search||statusFilter!=='all'?'没有符合筛选条件的选题。':'这个范围还没有收录选题。在对话中采用选题后会显示在这里。'}</p>}{error&&<p role="alert">{error}</p>}
    <footer className={styles.pagination}><span>显示 {count(rows.length?(currentPage-1)*15+1:0)}–{count(Math.min(currentPage*15,rows.length))} / {count(rows.length)} 条</span><div><button disabled={!libraryReady||currentPage<=1} onClick={()=>setPage(currentPage-1)}>上一页</button><span>{count(currentPage)} / {count(pages)}</span><button disabled={!libraryReady||currentPage>=pages} onClick={()=>setPage(currentPage+1)}>下一页</button></div></footer>
    <p className={styles.catalogNote}>“已发布”独立于稿件状态；修订草稿不会改变旧版的发布记录。预计日期不代表自动发布。</p>
   </div>
  </div>}
 </main>{strategyAccount?.strategyDraftId&&strategyAccount.sourceVersionId&&<StrategyOverviewDialog account={{projectId:strategyAccount.projectId,platform:strategyAccount.platform,account:(strategyAccount.displayName??strategyAccount.account),strategyDraftId:strategyAccount.strategyDraftId,pendingStrategyDraftId:strategyAccount.pendingStrategyDraftId,sourceVersionId:strategyAccount.sourceVersionId,currentVersion:strategyAccount.currentVersion,profile:strategyAccount.profile}} onSaved={async()=>{const fresh=await library.refetch();const updated=(fresh.data?.businesses??[] as Business[]).flatMap((business:Business)=>business.accounts).find((account:Account)=>account.projectId===strategyAccount.projectId);if(updated)setStrategyAccount({...updated,currentVersion:updated.sourceVersion??undefined});}} onClose={()=>setStrategyAccount(null)}/>}</WorkspaceFrame>;
}


function PositionAction({ account, open }: { account: Account; open: () => void }) {
  const draftId = account.strategyDraftId;
  const draft = trpc.opc.read.useQuery({ draftId: draftId ?? '' }, { enabled: !!draftId, retry: false });
  const simulated = draft.data?.draftId === draftId && draft.data?.snapshot?.workflow?.id === 'sim-blank-seven';
  if (simulated) return <span>模拟报告不能改定位</span>;
  return <button onClick={open} disabled={draft.isFetching}>修改定位</button>;
}
