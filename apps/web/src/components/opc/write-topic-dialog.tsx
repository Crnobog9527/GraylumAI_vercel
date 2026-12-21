/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import {useState} from 'react';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription} from '@/components/ui/dialog';
import {Button} from '@/components/ui/button';
import {writingTarget} from './chat-intent';
import {readPending} from '@/app/(zh-hans)/app/runtime/send-input';

type Item={id:string;title:string;account:string};
export function WriteTopicDialog({items,adopted,input,close,adopt,ordinary,busy,notice,clear}:{
 items:Item[];adopted:Array<{itemId:string;sessionId:string}>;input:string;busy:boolean;notice:string;
 close:()=>void;adopt:(id:string)=>void;ordinary:()=>void;clear:()=>void;
}){
 const [id,setId]=useState(()=>writingTarget(input,items)??'');
 const [error,setError]=useState('');
 const sid=adopted.find(x=>x.itemId===id)?.sessionId;
 const selected=items.find(x=>x.id===id);
 function proceed(){
  if(!selected||busy)return;
  if(!sid){adopt(id);return;}
  try{
   if(localStorage.getItem('opc-runtime-input:'+sid)?.trim()||readPending(localStorage,sid)){
    setError('该选题还有未发出的内容，请先打开原稿处理。');return;
   }
   const token=crypto.randomUUID();
   sessionStorage.setItem('opc-write:'+sid,JSON.stringify({token,input}));
   clear();
   location.assign('/app/runtime?session='+sid+'&write='+token);
  }catch{setError('浏览器暂时不能保存写稿要求，请保留原消息。');}
 }
 return <Dialog open onOpenChange={open=>{if(!open&&!busy)close();}}>
  <DialogContent className="max-h-[85dvh] overflow-auto sm:max-w-md">
   <DialogHeader><DialogTitle>接着写哪条选题？</DialogTitle>
    <DialogDescription>先采用选题存入资料库。开始写稿后，在对应选题下延续创作，按实际用量扣积分。</DialogDescription>
   </DialogHeader>
   <select className="w-full min-w-0 rounded-lg border p-2" aria-label="写稿选题" disabled={busy}
    value={selected?id:''} onChange={e=>{setId(e.target.value);setError('');}}>
    <option value="">请选择选题</option>
    {items.map(x=><option key={x.id} value={x.id}>{x.title} · {x.account}</option>)}
   </select>
   <p className="max-h-32 overflow-auto whitespace-pre-wrap break-words">{input}</p>
   {notice&&<p role="alert">{notice}</p>}
   {error&&<p role="alert">{error} {sid&&<a className="underline" href={'/app/runtime?session='+sid}>打开原稿</a>}</p>}
   <Button disabled={!selected||busy} onClick={proceed}>{sid?'开始写稿':'采用这个选题'}</Button>
   <Button disabled={busy} variant="outline" onClick={ordinary}>继续讨论选题</Button>
   <Button disabled={busy} variant="ghost" onClick={close}>返回编辑</Button>
  </DialogContent>
 </Dialog>;
}
