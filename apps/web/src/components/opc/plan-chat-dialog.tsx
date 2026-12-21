/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import {useRef,useState} from 'react';
import {trpc} from '@/trpc/client';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription} from '@/components/ui/dialog';
import {Button} from '@/components/ui/button';
import {platformName} from '@/components/publish-monitor/labels';

type Account={projectId:string;platform:string;displayName?:string;account:string;
 sourceVersionId?:string;strategyDraftId?:string;pendingStrategyDraftId?:string};
export type PlanContext={sessionId?:string;accountId?:string};
export function PlanChatDialog({context,input,close,ordinary,clear}:{
 context:PlanContext;input:string;close:()=>void;ordinary?:()=>void;clear:()=>void;
}){
 const library=trpc.opc.library.useQuery({search:'',from:null,to:null});
 const accounts=(library.data?.businesses??[]).flatMap((b:{accounts:Account[]})=>b.accounts) as Account[];
 const [picked,setPicked]=useState(context.accountId??''),[error,setError]=useState('');
 const account=accounts.find(x=>x.projectId===picked);
 const locked=useRef(false),plan=trpc.opc.planChat.useMutation();
 const label=(x:Account)=>platformName(x.platform)+' · '+(x.displayName??x.account);
 const ready=account?.sourceVersionId&&account.strategyDraftId&&!account.pendingStrategyDraftId;
 async function start(){
  if(locked.current||!ready||!account?.strategyDraftId||!account.sourceVersionId)return;
  locked.current=true;setError('');
  try{
   const payload={accountId:picked,draftId:account.strategyDraftId,sourceVersionId:account.sourceVersionId,sessionId:context.sessionId,input:input.trim()};
   const key='opc-chat-plan:'+(context.sessionId??picked);
   const previous=JSON.parse(sessionStorage.getItem(key)??'null');
   const requestId=previous?.payload===JSON.stringify(payload)?previous.requestId:crypto.randomUUID();
   sessionStorage.setItem(key,JSON.stringify({requestId,payload:JSON.stringify(payload)}));
   const result=await plan.mutateAsync({...payload,requestId});
   sessionStorage.removeItem(key);clear();
   location.assign('/app/positioning/'+account.strategyDraftId+'/topics?session='+result.sessionId);
  }catch{locked.current=false;setError('未确认策划结果。请先核对账号定位和最近对话，原消息已保留。');}
 }
 return <Dialog open onOpenChange={open=>{if(!open&&!locked.current)close();}}>
  <DialogContent className="max-h-[85dvh] overflow-auto sm:max-w-md">
   <DialogHeader><DialogTitle>按账号定位策划选题？</DialogTitle>
    <DialogDescription>确认后在这条对话里接着聊，按实际用量扣积分。采用选题后才会存入资料库。</DialogDescription>
   </DialogHeader>
   {context.accountId?<strong>{account?label(account):'当前账号'}</strong>:
    <select disabled={plan.isPending} aria-label="选择内容账号" value={picked}
     onChange={e=>setPicked(e.target.value)} className="w-full rounded-lg border p-2">
     <option value="">选择要关联的内容账号</option>
     {accounts.map(x=><option key={x.projectId} value={x.projectId}>{label(x)}</option>)}
    </select>}
   <p className="max-h-36 overflow-auto whitespace-pre-wrap break-words">{input}</p>
   {library.error?<p role="alert">暂时无法读取账号。</p>:!library.isPending&&!ready&&
     (picked||!accounts.length)?<p role="status">请先完成并确认账号定位。</p>:null}
   {error&&<p role="alert">{error}</p>}
   <Button disabled={!ready||plan.isPending} onClick={()=>void start()}>开始策划</Button>
   {ordinary&&<Button variant="outline" disabled={plan.isPending} onClick={ordinary}>仅作为普通消息发送</Button>}
   <Button variant="ghost" disabled={plan.isPending} onClick={close}>{ordinary?'返回编辑':'取消'}</Button>
  </DialogContent>
 </Dialog>;
}
