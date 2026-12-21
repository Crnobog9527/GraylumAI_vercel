/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import {useState} from 'react';
import {trpc} from '@/trpc/client';

export function PreviousChatNotes({sessionId}:{sessionId:string}){
 const [open,setOpen]=useState(false);
 return <details onToggle={e=>setOpen(e.currentTarget.open)}>
  <summary className="cursor-pointer py-2 text-sm">查看纪要、对话成果和对比记录</summary>
  {open&&<Records sessionId={sessionId}/>}
 </details>;
}
function Records({sessionId}:{sessionId:string}){
 const notes=trpc.opc.chatExtras.useQuery({sessionId},{gcTime:0});
 if(notes.isPending)return <p role="status">正在读取记录…</p>;
 if(notes.error)return <p role="alert">暂时无法读取，请稍后重试。</p>;
 return notes.data?.length?notes.data.map((note,i)=>
  <p key={i} className="my-2 whitespace-pre-wrap break-words text-sm">{note.text}</p>):<p>这条对话还没有相关记录。</p>;
}
