/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, Feather, Square } from 'lucide-react';
import s from './panel.module.css';

export const previewOn = process.env.NODE_ENV === 'development' && process.env.NEXT_PUBLIC_COACH_PREVIEW === '1';

type Scope = { actor: string; brand: string; work: string; platform: string; node: string; field: string; source: string };
type Exchange = { question: string; reply: string };
export type Values = Record<string,string>;
type Thread = {
  draft: string; log: Exchange[]; interrupted?: string; values: Values; proposed?: Values;
  notice?: string;
};
const empty: Thread = { draft:'', log:[], values:{} };
type Threads = Record<string, Thread>;
const Context = createContext<{threads: Threads; update: (key:string, next:Thread) => void} | null>(null);

// Only this mounted, authorized workspace owns the simulation. No browser cache of report or voice data.
export function Conversations({children}: {children: ReactNode}) {
  const [threads,set] = useState<Threads>({});
  return <Context.Provider value={{threads, update:(key,next) => set(old=>({...old,[key]:next}))}}>{children}</Context.Provider>;
}

export function useThread({actor,brand,work,platform,node,field,source}: Scope) {
  const store = useContext(Context);
  if (!store) throw Error('Missing conversations');
  const key = JSON.stringify([actor,brand,work,platform,node,field,source]);
  const thread = store.threads[key] ?? empty;
  return {key, thread, change:(patch:Partial<Thread>)=>store.update(key,{...thread,...patch})};
}

type Conversation = ReturnType<typeof useThread>;
type Props = {
  chat: Conversation; role: string; subject: string; intro: string; quick: string[]; material: string;
  answer: (text:string) => { reply:string; proposal?:Values; values?:Values };
  selector?: ReactNode; children?: ReactNode; placeholder?: string;
};
export function CoachPanel(props: Props) {
  return <ConversationPanel key={props.chat.key} {...props}/>;
}

export function Decision({chat,voice=false}: {chat: Conversation; voice?: boolean}) {
  const {thread,change}=chat;
  if (!thread.proposed) return null;
  return <div className={s.actions}>
    <button className={s.primary} onClick={()=>change({values:thread.proposed,proposed:undefined,notice:'已采用到预览，未保存。'})}>
      {voice?'就用这版（仅预览）':'采用到预览'}</button>
    <button onClick={()=>change({proposed:undefined,notice:'已放弃这次建议。'})}>{voice?'不改了':'不用'}</button>
  </div>;
}

function ConversationPanel({chat,role,subject,intro,quick,material,answer,selector,children,placeholder}:Props) {
  const {thread,change}=chat;
  const {draft,log,interrupted}=thread;
  const [pending,wait]=useState('');
  const list=useRef<HTMLDivElement>(null);
  const last=useRef({answer,change,log});
  useEffect(()=>{ last.current={answer,change,log}; });
  useEffect(()=>{
    if (!pending) return;
    const timer=setTimeout(()=>{
      const current=last.current;
      if (!navigator.onLine) {
        current.change({notice:'网络中断，可恢复本次提问。'});
      } else {
        const result=current.answer(pending);
        current.change({log:[...current.log,{question:pending,reply:result.reply}],interrupted:undefined,
          ...(result.proposal && {proposed:result.proposal}), ...(result.values && {values:result.values}), notice:undefined});
      }
      wait('');
    },550);
    return ()=>clearTimeout(timer);
  },[pending]);
  useEffect(()=>{ if(list.current) list.current.scrollTop=list.current.scrollHeight; },[pending,log,thread.notice]);
  function send(text:string,typed=false) {
    if (pending || !text.trim()) return;
    if (!navigator.onLine) { change({notice:'网络不可用，恢复连接后可重试。'}); return; }
    if (text.length>1000) { change({notice:'每次最多 1000 字，请缩短后再发。'}); return; }
    change({draft:typed?'':draft,interrupted:text.trim(),notice:undefined});
    wait(text.trim());
  }
  return <aside className={s.panel} aria-label="AI 教练">
    <header><Feather size={18}/><strong>AI 教练</strong><small>{role}</small><span>{subject}</span></header>
    <div className={s.log} role="log" ref={list}>
      <p>{intro}</p>
      {log.map(({question,reply},i)=><div key={i}><p className={s.mine}>{question}</p><p>{reply}</p></div>)}
      {pending && <><p className={s.mine}>{pending}</p><p role="status">正在准备模拟回复…</p></>}
      {thread.notice && <p role="status">{thread.notice}</p>}
      {!pending && interrupted && <p>已暂停 · {interrupted}</p>}
      {!pending && <div className={s.actions}>{interrupted ? <>
        <button onClick={()=>send(interrupted)}>恢复提问</button>
        <button onClick={()=>change({interrupted:undefined,notice:undefined})}>放弃提问</button>
      </> : quick.map(q=><button key={q} onClick={()=>send(q)}>{q}</button>)}</div>}
    </div>
    {selector}
    <fieldset disabled={!!pending || !!interrupted}>{children}</fieldset>
    <details><summary>这次会带上哪些资料</summary>{material}</details>
    <div className={s.composer}>
      <textarea aria-label="给教练发消息" value={draft} placeholder={placeholder ?? '也可以用自己的话说…'}
        onChange={e=>change({draft:e.target.value})} onKeyDown={e=>{
          if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();if(!interrupted) send(draft,true);}
        }}/>
      <footer><span>模拟回复 · 0 积分</span>
        {pending ? <button aria-label="取消回复" onClick={()=>wait('')}><Square size={14}/></button>
          : <button aria-label="发送" disabled={!draft.trim() || !!interrupted} onClick={()=>send(draft,true)}><ArrowUp size={18}/></button>}
      </footer>
    </div>
  </aside>;
}
