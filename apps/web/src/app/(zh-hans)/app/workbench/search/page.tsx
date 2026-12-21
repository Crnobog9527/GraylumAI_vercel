'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { indexChats, chatHref, type HistoryDraft, type ChatRow, type HistoryAccount, type HistoryWork } from '@/components/opc/chat-history';
import { useChatFlag } from '@/components/opc/use-chat-flag';
import { WorkspaceFrame } from '@/components/opc/workspace-frame';
import { trpc } from '@/trpc/client';
import { useScrollPosition } from '@/components/opc/use-scroll-position';
import styles from './workspace-search.module.css';
import { PageSkeleton } from '@/components/ui/page-skeleton';
import { asRequiredLevel, memberOnlyNote } from '@/lib/member-only';
// The platform names in Chinese (小红书, 抖音), never the stored code (#1904's table).
import { platformName } from '@/components/publish-monitor/labels';
import {opcRejectedCopy,opcUnconfirmedCopy} from '@/lib/opc-error-copy';

type Work = HistoryWork;
type Business = { businessId:string; accounts:HistoryAccount[] };
type Draft = HistoryDraft & {state?:string};
type Result = {id:string; label:string; title:string; href:string; archived:boolean; time:string; chat?:ChatRow; work?:Work};
export default function WorkspaceSearch(){
 return <Suspense fallback={<PageSkeleton rows={4} label="正在读取对话"/>}><SearchRoute/></Suspense>;
}
function SearchRoute(){
 const params=useSearchParams();
 return <HistoryResults key={params.toString()} account={params.get('account')??''} archived={params.get('state')==='archived'}/>;
}
function HistoryResults({account,archived}:{account:string;archived:boolean}){
 const [query,setQuery]=useState(''),[returnTo,setReturnTo]=useState(''),[restoring,setRestoring]=useState(''),[error,setError]=useState('');
 const [accountId,setAccount]=useState(account),[state,setState]=useState(archived?'archived':'all'),[since,setSince]=useState(''),[count,setCount]=useState(40);
 const [keyword,setKeyword]=useState('');

 useEffect(()=>{const id=setTimeout(()=>setKeyword(query.trim()),250);return()=>clearTimeout(id);},[query]);
 useEffect(()=>setCount(40),[accountId,state,since,query]);
 const history=trpc.opc.chatSearch.useQuery({search:keyword},{gcTime:0});

 const library=trpc.opc.library.useQuery({search:'',from:null,to:null});
 const drafts=trpc.opc.list.useQuery();
 const modules=trpc.modules.getModules.useQuery({limit:100,offset:0,sortBy:'newest'});
 const changeWorkUi=trpc.opc.workUiChange.useMutation();
 useEffect(()=>{const params=new URL(location.href).searchParams;setReturnTo(params.get('returnTo')??sessionStorage.getItem('opc-work-return')??'');},[]);
 const back=/^\/app\/(runtime\?session=[0-9a-f-]{36}|positioning\/[0-9a-f-]{36}(\/topics)?)([&#?].*)?$/i.test(returnTo)?returnTo:'/app/positioning';
 const profile=trpc.user.getUserProfile.useQuery();
 const scrollProps=useScrollPosition(profile.data?.id?'opc-search-scroll:'+profile.data.id+':'+(query):null,library.isSuccess&&drafts.isSuccess&&modules.isSuccess);
 // A platform matches by its code and by the Chinese name the rows show (小红书 as well as xiaohongshu).
 const normalized=query.trim().toLocaleLowerCase();
 const matches=(...values:(string|undefined|null)[])=>!normalized||values.some(value=>value?.toLocaleLowerCase().includes(normalized));
 const businesses=(library.data?.businesses??[]) as Business[];
 const flag=useChatFlag(businesses);
 const accounts=businesses.flatMap(business=>business.accounts);
 const list=(drafts.data?.drafts??[]) as Draft[];
 const chats=indexChats(history.data??[],list);
 const assigned=new Set(accounts.map(a=>a.strategyDraftId).filter(Boolean));
 const results:Result[]=[];
 const hit=(id?:string)=>keyword===query.trim()&&!!id&&chats.index.get(id)?.hit;
 function add(row:ChatRow,label:string){
  if(!matches(row.title,label)&&!hit(row.sessionId))return;
  results.push({id:row.sessionId,label,title:row.title,href:chatHref(row),archived:row.archived,time:row.lastActivityAt,chat:row});
 }
 function strategy(draft:Draft,label:string,title:string){
  if(draft.conversationDeleted||(!matches(label,title)&&!hit(draft.sessionId)))return;
  const chat=chats.index.get(draft.sessionId??'');
  results.push({id:draft.draftId,label,title,href:'/app/positioning/'+draft.draftId,archived:!!chat?.archived,
   chat:chat?.archived?chat:undefined,time:chat?.lastActivityAt??''});
 }
 for(const a of accounts){
  if(accountId&&a.projectId!==accountId)continue;
  const label=platformName(a.platform)+' · '+(a.displayName??a.account);
  const draft=list.find(d=>d.draftId===a.strategyDraftId);
  if(draft)strategy(draft,label,'定位策略');
  for(const row of chats.account(a))if(!row.work)add(row,label);
  for(const item of a.items){
   const meta=chats.index.get(item.sessionId);
   if(item.deleted||(!meta&&accountId&&!item.archived&&!item.content?.length&&!item.pinned))continue;
   if(!matches(item.chatName??item.title,item.brief,label,a.platform,a.account)&&!hit(item.sessionId))continue;
   results.push({id:item.workItemId,title:item.chatName??item.title,label,archived:!!item.archived,work:item,
    href:'/app/runtime?session='+item.sessionId,time:meta?.lastActivityAt??item.lastActivityAt??''});
  }
 }
 if(!accountId||accountId==='unlinked'){
  for(const row of chats.loose(assigned))add(row,row.draftId?'历史对话 · 未关联账号':'未关联账号');
  for(const d of list.filter(d=>!assigned.has(d.draftId))){
   strategy(d,d.state==='published'?'已确认':'进行中',(d.businessName??'新账号')+' · 定位分析');
   for(const row of chats.topics(d))add(row,d.businessName??'待归类');
  }
 }
 const filtered=results.filter(r=>(state==='all'||r.archived===(state==='archived'))&&(!since||Date.parse(r.time)>=Date.parse(since+'T00:00')))
  .sort((a,b)=>Number(a.archived)-Number(b.archived)||(Date.parse(b.time)||0)-(Date.parse(a.time)||0));
 const skills=(modules.data?.modules??[]).filter(module=>matches(module.title,module.description));
 async function changeArchive(item:Work){
  const action:'archive'|'restore'=item.archived?'restore':'archive';
  if(changeWorkUi.isPending)return;
  const key='opc-work-ui:'+item.workItemId,raw=sessionStorage.getItem(key);
  const frozen: {workItemId:string;requestId:string;expectedRevision:number;action:typeof action}=raw?JSON.parse(raw)
   :{workItemId:item.workItemId,requestId:crypto.randomUUID(),expectedRevision:item.uiRevision??1,action};
  if(raw&&frozen.action!==action){setError('上一次对这项工作的操作还不确定有没有成功。请先回到工作列表把它处理完，再来操作。');return;}
  sessionStorage.setItem(key,JSON.stringify(frozen));setRestoring(item.workItemId);setError('');
  try{await changeWorkUi.mutateAsync(frozen);sessionStorage.removeItem(key);await library.refetch();}
  catch(cause){const code=cause instanceof Error?cause.message:'';if(['OPC_VERSION_CONFLICT','OPC_REQUEST_CONFLICT','OPC_DENIED','OPC_LIBRARY_INVALID'].includes(code)){sessionStorage.removeItem(key);await library.refetch();setError(item.archived?opcRejectedCopy(code,'restore'):'归档未成功，请核对最新记录。');
   }else setError(item.archived?opcUnconfirmedCopy('restore','恢复'):'归档结果未确认，请重试同一操作。');
  }
  finally{setRestoring('');}
 }
 return <WorkspaceFrame area="search"><main {...scrollProps} className={styles.page}>
  <header className={styles.heading}><h1>搜索</h1><Link href={back}>返回原工作 →</Link></header>
  <p className={styles.intro}>可按标题、消息内容、账号和日期查找对话。打开具体工作才会切换对话；恢复归档不会自动打开。</p>
  <label className={styles.search} htmlFor="workspace-search">搜索工作或功能</label>
  <input id="workspace-search" className={styles.searchInput} type="search" maxLength={150} autoFocus placeholder="输入标题、消息、平台或账号" value={query} onChange={event=>setQuery(event.target.value)}/>
  {error&&<p role="alert" className={styles.error}>{error}</p>}
  <div className={styles.results}>
   <section aria-label="工作记录"><h2>全部对话与工作</h2>
    <div className={styles.filters}>
     <select aria-label="账号" value={accountId} onChange={e=>setAccount(e.target.value)}>
      <option value="">全部账号</option><option value="unlinked">未关联账号</option>
      {accounts.map(a=><option key={a.projectId} value={a.projectId}>{platformName(a.platform)} · {a.displayName??a.account}</option>)}
     </select>
     <select aria-label="归档状态" value={state} onChange={e=>setState(e.target.value)}>
      <option value="all">全部状态</option><option value="recent">未归档</option><option value="archived">已归档</option>
     </select>
     <label>起始日期 <input type="date" value={since} onChange={e=>setSince(e.target.value)}/></label>
    </div>
    {flag.error&&<p role="alert">{flag.error}</p>}
    {history.error||library.error||drafts.error?<p role="alert">部分记录未能读取，请刷新重试。</p>:
     history.isPending||library.isPending||drafts.isPending||query.trim()!==keyword?<p role="status">正在查找…</p>:
     !filtered.length&&<p className={styles.empty}>没有匹配的工作。</p>}
    {filtered.slice(0,count).map(r=><div key={r.id} className={styles.workRow}>
     <Link className={styles.row} href={r.href}><strong>{r.title}</strong><small>{r.label}{r.archived?' · 已归档':''}</small></Link>
     {r.work&&<button disabled={!!restoring} onClick={()=>void changeArchive(r.work!)}>
      {restoring===r.work.workItemId?'处理中…':r.archived?'恢复':'归档'}</button>}
     {r.chat&&flag.readOnly(r.chat)&&<small>档案已归档，只读</small>}
     {r.chat&&!flag.readOnly(r.chat)&&<button onClick={()=>void flag.change(r.chat!,'archived')}>{r.archived?'恢复':'归档'}</button>}
    </div>)}
    {filtered.length>count&&<button className={styles.more} onClick={()=>setCount(n=>n+40)}>加载更多对话</button>}
   </section>
   <section aria-label="功能"><h2>功能</h2>{modules.isLoading&&<PageSkeleton compact rows={3} label="功能读取中"/>}{modules.error&&<p role="alert">功能目录暂不可用。</p>}{skills.map(module=><Link className={styles.row} href={'/app/workbench/marketplace?module='+encodeURIComponent(module.id)+'&returnTo='+encodeURIComponent(back)} key={module.id}><strong>{module.title}</strong>{asRequiredLevel(module.required_member_level)&&<small data-testid="member-only-note">{memberOnlyNote(asRequiredLevel(module.required_member_level)!)}</small>}<small>{module.description}</small></Link>)}{!modules.isLoading&&!skills.length&&<p className={styles.empty}>没有匹配的功能。</p>}{modules.data?.hasMore&&<Link className={styles.more} href={'/app/workbench/marketplace?returnTo='+encodeURIComponent(back)}>在功能广场浏览更多 →</Link>}</section>
  </div>
 </main></WorkspaceFrame>;
}
