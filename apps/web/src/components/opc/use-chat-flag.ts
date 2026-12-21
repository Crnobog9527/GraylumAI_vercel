/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useRef, useState } from 'react';
import { trpc } from '@/trpc/client';
import type { ChatMeta } from './chat-history';

export function useChatFlag(){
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
 return {change,error,archive:(sessionId:string)=>change({sessionId,archived:false,pinned:false},'archived')};
}
