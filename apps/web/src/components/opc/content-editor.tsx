'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { trpc } from '@/trpc/client';
import { VersionCompare } from './version-compare';
import { ContentErasureDialog } from './content-erasure-dialog';
import { ContentDraftView } from './content-draft-view';
import styles from './content-editor.module.css';
// A phone shows the full editor as a sheet from the foot of the screen (bottom-sheet.module.css; nothing changes above 639px).
import sheet from '@/components/design/bottom-sheet.module.css';
import { PageSkeleton } from '@/components/ui/page-skeleton';
import {workWriteRefusal,OPC_SAVED_HISTORY_STALE,opcRejectedCopy,opcSavedCopy,opcUnconfirmedCopy} from '@/lib/opc-error-copy';

export type ContentVersion={id:string;kind:string;version:number;status:string;title?:string|null;body:string|null;contentAvailable?:boolean;sourceContentId:string|null;executionId:string|null;requestId:string};
export type EditableItem={workItemId:string;sessionId:string;title:string;brief:string|null;contentType?:string;platform:string;account:string;sourceAvailable:boolean;content:ContentVersion[]};
type Draft={baseVersion:number;sourceContentId:string|null;title:string;body:string};
type Frozen=Draft&{workItemId:string;requestId:string;expectedVersion:number;kind:'brief'|'script';status:'draft'|'final'};
export type ContentEditorHandle={finalize:()=>void};
/** A script typed here before any script was saved: the rule is the database's (a manual script descends from a saved one). */
export const SCRIPT_NEEDS_SOURCE='手动修改口播稿，要先有一版已保存的口播稿：在对话里让 AI 写一版，点回复下的「存为口播稿」，再回到这里修改。你的编辑仍保留。';

export const ContentEditor=forwardRef<ContentEditorHandle,{item:EditableItem;onSaved:()=>Promise<unknown>;onFinalized?:()=>void;children?:ReactNode}>(function ContentEditor({item,onSaved,onFinalized,children},ref){
 const kind=item.contentType==='video'?'script':'brief';
 const contentLabel=kind==='script'?'口播稿':item.contentType==='image_text'?'图文':'文章';
 const versions=useMemo(()=>item.content.filter(version=>version.kind===kind).sort((a,b)=>b.version-a.version),[item.content,kind]);
 const latest=versions[0]??null;
 const key='opc-content-draft:'+item.workItemId+':'+kind;
 const pendingKey='opc-content-save:'+item.workItemId+':'+kind;
 const [draft,setDraft]=useState<Draft|null>(null),[error,setError]=useState(''),[saved,setSaved]=useState('');
 const [pendingStatus,setPendingStatus]=useState<Frozen['status']|null>(null);
 const pending=pendingStatus!==null;
 const recoverLabel=pendingStatus==='final'?'恢复原定稿':'恢复草稿同步';
 const [history,setHistory]=useState(false),[expanded,setExpanded]=useState(false);
 const [erasing,setErasing]=useState<{id:string;name:string;ids:string[]}|null>(null);
 const expandedTrigger=useRef<HTMLButtonElement>(null),historyTrigger=useRef<HTMLButtonElement>(null);
 const mounted=useRef(false),expandedOpen=useRef(false);
 expandedOpen.current=expanded;
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 const [expandedDraft,setExpandedDraft]=useState<Draft|null>(null);
 const saving=useRef(false),saveSequence=useRef(0);
 const lastSave=useRef<Pick<ContentVersion,'id'|'version'|'status'|'title'|'body'>|null>(null);
 const saveMutation=trpc.opc.saveContentManual.useMutation({networkMode:'always'});
 useEffect(()=>{
  try{
   const legacyDraft='opc-content-draft:'+item.workItemId;
   const legacyPending='opc-content-save:'+item.workItemId;
   const oldPending=localStorage.getItem(legacyPending);
   const pendingKind=oldPending?(JSON.parse(oldPending) as Frozen).kind:null;
   const oldDraft=localStorage.getItem(legacyDraft);
   if(oldDraft){
    const old=JSON.parse(oldDraft) as Draft;
    const sourceKind=item.content.find(version=>version.id===old.sourceContentId)?.kind;
    const knownKinds=[...new Set(item.content.filter(version=>version.kind==='brief'||version.kind==='script').map(version=>version.kind))];
    const oldKind=pendingKind??sourceKind??(knownKinds.length===1?knownKinds[0]:knownKinds.length===0?kind:null);
    if(oldKind==='brief'||oldKind==='script'){
     const scopedDraft='opc-content-draft:'+item.workItemId+':'+oldKind;
     if(!localStorage.getItem(scopedDraft))localStorage.setItem(scopedDraft,oldDraft);
     else localStorage.setItem(legacyDraft+':backup',oldDraft);
     localStorage.removeItem(legacyDraft);
    }else setError('检测到旧版未归类编辑；原输入仍保留在本机，请先核对稿件类型。');
   }
   if(oldPending){
    const scopedPending='opc-content-save:'+item.workItemId+':'+pendingKind;
    if(!localStorage.getItem(scopedPending))localStorage.setItem(scopedPending,oldPending);
    localStorage.removeItem(legacyPending);
   }
   const cached=localStorage.getItem(key);
   setDraft(cached?JSON.parse(cached) as Draft:{baseVersion:latest?.version??0,sourceContentId:latest?.id??null,title:latest?.title||item.title,body:latest?.body??''});
   const request=localStorage.getItem(pendingKey);
   setPendingStatus(request?(JSON.parse(request) as Frozen).status:null);
  }catch{setError('本机未保存的编辑无法读取，请先保留当前页面内容。');}
 // A new server version must never replace local unsaved input.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[item.workItemId,kind]);
 useEffect(()=>{
  if(!latest||localStorage.getItem(key))return;
  setDraft(current=>current&&current.baseVersion<latest.version?{baseVersion:latest.version,sourceContentId:latest.id,title:latest.title||item.title,body:latest.body??''}:current);
 },[latest?.id,item.title,key]);
 // Keep text and its version basis together while late server results refresh the main draft.
 function openExpanded(){if(!draft)return;setExpandedDraft({...draft});setExpanded(true);}
 function change(patch:Partial<Draft>){
  if(!draft)return;
  const next={...draft,...patch};
  try{
   localStorage.setItem(key,JSON.stringify(next));
   setDraft(next);
   if(pending)return;
   if(next.baseVersion>=(latest?.version??0))setError('');
   setSaved('正在自动同步草稿…');
  }
  catch{setError('无法保留未保存编辑，请检查本机存储。');}
 }
 useEffect(()=>{
  if(!draft||!item.sourceAvailable||!draft.title.trim()||!draft.body.trim()||pending||error||!localStorage.getItem(key)||localStorage.getItem(pendingKey))return;
  const timer=window.setTimeout(()=>{void save('draft');},1500);
  return()=>window.clearTimeout(timer);
 // Save a settled edit, never every keystroke. The existing idempotent save handles recovery.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[draft,pending,error,key,pendingKey,item.sourceAvailable]);
 async function save(status:'draft'|'final',offeredBody?:string){
  if(saving.current||!draft||!item.sourceAvailable||latest&&latest.contentAvailable===false)return;
  const pendingRaw=localStorage.getItem(pendingKey);
  const body=(offeredBody??draft.body).trim(),title=draft.title.trim();
  if(!pendingRaw&&(!title||!body)){setError('请填写标题和正文。');return;}
  if(!pendingRaw&&(body.length>20000||title.length>160)){setError('标题或正文超出长度限制。');return;}
  // A successful save can advance the draft before the library query refreshes.
  // Compare against that response until the query catches up, so a second tap cannot duplicate a final.
  const known=lastSave.current?.id===draft.sourceContentId&&(latest?.version??0)<draft.baseVersion?lastSave.current:latest;
  if(!pendingRaw&&known?.version===draft.baseVersion&&known.status===status&&known.title===title&&known.body===body){
   localStorage.removeItem(key);setSaved('当前内容已经是已保存版本。');if(status==='final'&&mounted.current&&!expandedOpen.current)onFinalized?.();return;
  }
  setError('');setSaved('');
  let action=status;
  const sequence=++saveSequence.current;
  saving.current=true;
  let confirmed:string|undefined;
  let rejected=false;
  try{
   confirmed=await navigator.locks.request(pendingKey,async()=>{
    const raw=localStorage.getItem(pendingKey);
    if(pendingStatus&&!raw){setPendingStatus(null);return;}
    const frozen:Frozen=raw?JSON.parse(raw):{...draft,body,title,workItemId:item.workItemId,requestId:crypto.randomUUID(),expectedVersion:draft.baseVersion,kind,status};
    if(!raw)localStorage.setItem(pendingKey,JSON.stringify(frozen));
    action=frozen.status;
    setPendingStatus(action);
    if(!navigator.onLine){
     const label=action==='final'?'恢复原定稿':'恢复草稿同步';
     setError('网络已断开，稿件已保留在本机。请联网后点「'+label+'」。');
     return;
    }
    const result=await saveMutation.mutateAsync({
     workItemId:frozen.workItemId,requestId:frozen.requestId,expectedVersion:frozen.expectedVersion,
     sourceContentId:frozen.sourceContentId,kind:frozen.kind,status:frozen.status,title:frozen.title,body:frozen.body,
    }) as {id:string;version:number;status:string};
    lastSave.current={...result,title:frozen.title,body:frozen.body};
    localStorage.removeItem(pendingKey);setPendingStatus(null);
    const currentRaw=localStorage.getItem(key);
    const current:Draft=currentRaw?JSON.parse(currentRaw):draft;
    const next={...current,baseVersion:result.version,sourceContentId:result.id};
    if(current.title.trim()===frozen.title&&current.body.trim()===frozen.body){
     localStorage.removeItem(key);
     setSaved(opcSavedCopy(result.version,result.status));
    }else{
     localStorage.setItem(key,JSON.stringify(next));
     setSaved('正在自动同步草稿…');
    }
    setDraft(next);
    return result.status;
   });
  }catch(cause){
   const code=workWriteRefusal(cause);
   if(code){
    rejected=true;
    localStorage.removeItem(pendingKey);setPendingStatus(null);
    setError(code==='OPC_VERSION_CONFLICT'?'已有更新版本。你的编辑已保留，请比较历史后再明确重试。'
     // CONTENT-CONVERSATION-2 (validation of #1996): a script edited by hand must start from a saved one (opc_content_manual_save).
     :code==='OPC_CONTENT_SOURCE'&&kind==='script'?SCRIPT_NEEDS_SOURCE
     :opcRejectedCopy(code,action==='final'?'finalize':'draft',{kept:true}));
   }else setError(action==='final'?opcUnconfirmedCopy('finalize','恢复原定稿'):opcUnconfirmedCopy('draft','恢复草稿同步'));
  }finally{saving.current=false;}
  // Only writes share the lock. A slow refresh must not swallow another edit or an explicit final.
  if(!confirmed&&!rejected)return;
  try{
   await onSaved();
   if(confirmed==='final'&&sequence===saveSequence.current&&mounted.current&&!expandedOpen.current&&!localStorage.getItem(key))onFinalized?.();
  }catch{
   if(confirmed&&sequence===saveSequence.current&&!localStorage.getItem(key))setError(OPC_SAVED_HISTORY_STALE);
  }
 }
 useImperativeHandle(ref,()=>({finalize:()=>{void save('final');}}));
 if(!draft)return <PageSkeleton compact rows={4} label="当前成果读取中"/>;
 const unavailable=!item.sourceAvailable||Boolean(latest&&latest.contentAvailable===false);
 return <ContentDraftView platform={item.platform} account={item.account} contentLabel={contentLabel} unavailable={unavailable}
  title={draft.title} body={draft.body} onTitle={title=>change({title})} onBody={body=>change({body})}
  versionLine={latest?'账号已保存 v'+latest.version+' · '+(latest.status==='final'?'已定稿':'草稿'):'草稿会在停止输入后自动同步到账号'}
  saved={saved} error={error} rebaseVersion={latest&&draft.baseVersion<latest.version&&!pending?latest.version:null}
  onRebase={()=>{if(!latest)return;change({baseVersion:latest.version,sourceContentId:latest.id});setError('');}}
  pending={pending} recoverLabel={recoverLabel} recoverDisabled={saveMutation.isPending} onRecover={()=>pendingStatus&&save(pendingStatus)}
  expandRef={expandedTrigger} onExpand={openExpanded} historyRef={historyTrigger} onHistory={()=>setHistory(true)}
  onErase={latest?()=>setErasing({id:latest.id,name:(latest.title||item.title)+' · 全部版本',ids:versions.map(v=>v.id)}):undefined}
  finalizeDisabled={pending||saveMutation.isPending||!item.sourceAvailable} onFinalize={()=>save('final')}
  overlay={<>
  {expanded&&expandedDraft&&<Dialog.Root open onOpenChange={setExpanded}><Dialog.Overlay className={`${styles.backdrop} ${sheet.host}`}><Dialog.Content aria-label="编辑标题与正文" aria-describedby={undefined} className={`${styles.modal} ${sheet.panel}`} onCloseAutoFocus={event=>{event.preventDefault();expandedTrigger.current?.focus();}}><header><Dialog.Title asChild><h2>编辑标题与正文</h2></Dialog.Title><button aria-label="关闭编辑" onClick={()=>setExpanded(false)}>×</button></header><div className={styles.modalFields}><label>稿件标题<input aria-label="展开编辑标题" value={expandedDraft.title} maxLength={160} onChange={event=>setExpandedDraft({...expandedDraft,title:event.target.value})}/></label><label>{contentLabel+'正文'}<textarea aria-label="展开编辑正文" value={expandedDraft.body} maxLength={20000} onChange={event=>setExpandedDraft({...expandedDraft,body:event.target.value})}/></label></div><footer><p>确认修改后会自动同步为草稿。</p><div><button onClick={()=>setExpanded(false)}>取消</button><button className={styles.primary} onClick={()=>{change(expandedDraft);setExpanded(false);}}>确认修改</button></div></footer></Dialog.Content></Dialog.Overlay></Dialog.Root>}
  {erasing&&<ContentErasureDialog target={{kind:'content',id:erasing.id}} name={erasing.name}
   relatedIds={erasing.ids}
   onClose={finished=>{setErasing(null);if(!finished)return;
    // The whole kind family is gone; local unsaved text must not recreate it.
    try{localStorage.removeItem(key);localStorage.removeItem(pendingKey);}catch{/* Storage may be unavailable. */}
    setDraft({baseVersion:0,sourceContentId:null,title:item.title,body:''});setSaved('');setError('');}}/>}
  {history&&<VersionCompare returnFocusRef={historyTrigger} versions={versions} onClose={()=>setHistory(false)}/>}
  </>}>{children}</ContentDraftView>;
});
