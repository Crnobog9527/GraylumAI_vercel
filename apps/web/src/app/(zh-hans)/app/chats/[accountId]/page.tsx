'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { WorkspaceFrame } from '@/components/opc/workspace-frame';
import { WorkComposer, useFreeConversation } from '@/components/opc/work-composer';
import { ImageDropHint, useChatImages, useImageDrop } from '@/components/opc/composer-image';
import { platformName } from '@/components/publish-monitor/labels';
import { trpc } from '@/trpc/client';
import type { HistoryAccount } from '@/components/opc/chat-history';

type Account = HistoryAccount & {sourceVersionId?:string|null;pendingStrategyDraftId?:string|null};
function AccountChat({account}:{account:Account}){
 const [text,setText]=useState(''),[skill,setSkill]=useState('');
 const images=useChatImages(),drop=useImageDrop(images);
 const chat=useFreeConversation({chatAccount:account.projectId,withReferences:true});
 const {inputKey}=chat;
 useEffect(()=>{
  try{setText(sessionStorage.getItem(inputKey)??'');}catch{/* Storage is optional. */}
 },[inputKey]);
 function edit(value:string){
  setText(value);
  try{if(value)sessionStorage.setItem(inputKey,value);else sessionStorage.removeItem(inputKey);}
  catch{/* Keep the editable draft in memory if browser storage is unavailable. */}
 }
 return <main className="relative mx-auto flex h-full w-full max-w-3xl flex-col gap-5 overflow-auto px-5 py-8" {...drop.props}>
  <ImageDropHint show={drop.dragging}/>
  <p className="text-sm text-neutral-600">{platformName(account.platform)} · {account.displayName??account.account}</p>
  <h1 className="mt-auto text-2xl font-semibold">新对话</h1>
  {account.strategyDraftId&&account.sourceVersionId&&!account.pendingStrategyDraftId&&
   <Link className="w-fit rounded-full border px-4 py-2 text-sm" href={'/app/positioning/'+account.strategyDraftId+'/topics?new=1'}>
    第一周选题</Link>}
  <WorkComposer planning={{accountId:account.projectId}} value={text} onChange={edit} onSend={()=>void chat.send(text,skill,images.images)}
   disabled={chat.busy} images={images} skillId={skill} onSkillChange={setSkill}
   referenceList={chat.references} onReferencesChange={chat.setReferences}
   placeholder="想聊点什么？" note="对话保存在这个账号下。使用「第一周选题」可按已确认的定位策划选题。"/>
  {chat.error&&<p role="alert">{chat.error}</p>}
  <div className="mb-auto"/>
 </main>;
}
export default function NewAccountChat(){
 const {accountId}=useParams<{accountId:string}>();
 const library=trpc.opc.library.useQuery({search:'',from:null,to:null});
 const account=(library.data?.businesses??[]).flatMap((b:{accounts:Account[]})=>b.accounts).find((a:Account)=>a.projectId===accountId);
 return <WorkspaceFrame area="chat">{library.isPending?<p role="status">正在读取账号…</p>:
  library.error||!account?<p role="alert">暂时无法打开该账号。<Link href="/app/chats">返回对话</Link></p>:
  <AccountChat key={accountId} account={account}/>}</WorkspaceFrame>;
}
