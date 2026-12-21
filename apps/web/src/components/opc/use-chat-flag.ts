/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useRef, useState } from 'react';
import { useProfileBusinesses } from './profile-archive/profile-archive-api';
import { trpc } from '@/trpc/client';
import type { ChatMeta } from './chat-history';

export function useChatFlag(businesses:{businessId:string;accounts:{projectId:string}[]}[]){
 const profiles=useProfileBusinesses();
 const archived=new Set(profiles.businesses?.filter(b=>b.isArchived).map(b=>b.businessId));
 const readOnlyAccounts=new Set(businesses.filter(b=>archived.has(b.businessId)).flatMap(b=>b.accounts.map(a=>a.projectId)));
 function readOnly(row:{accountId?:string;draftId?:string}){
  return row.accountId?readOnlyAccounts.has(row.accountId):!!row.draftId&&!!profiles.businesses?.some(
   b=>b.isArchived&&b.drafts?.some(d=>d.draftId===row.draftId));
 }
 const utils=trpc.useUtils(),busy=useRef(false);
 const [error,setError]=useState('');
 async function change(row:Pick<ChatMeta,'sessionId'|'archived'|'pinned'>,flag:'archived'|'pinned'){
  if(busy.current)return;
  busy.current=true;setError('');
  try{
   await utils.client.opc.chatFlag.mutate({sessionId:row.sessionId,flag,value:!row[flag]});
  }catch{setError('操作未确认，请核对刷新后的列表。');}
  finally{
   await Promise.allSettled([utils.opc.conversations.invalidate(),utils.opc.chatSearch.invalidate()]);
   busy.current=false;
  }
 }
 return {change,error,readOnly,archive:(sessionId:string)=>change({sessionId,archived:false,pinned:false},'archived')};
}
