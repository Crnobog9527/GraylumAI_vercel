/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, Feather, Square } from 'lucide-react';
import s from './panel.module.css';

export const previewOn = process.env.NODE_ENV === 'development' && process.env.NEXT_PUBLIC_COACH_PREVIEW === '1';

type Scope = { actor: string; brand: string; work: string; platform: string; node: string; field: string; source: string };
type Exchange = { question: string; reply: string };
export type Values = Record<string,string>;
type Suggestion = { source:string; values:Values };
type Thread = {
  draft:string; log:Exchange[]; interrupted?:string; values:Values; basis?:string;
  pending?:{id:string; question:string; source:string};
  options:Suggestion[]; selected:number; notice?:string;
};
type Patch = Partial<Thread> | ((current:Thread)=>Partial<Thread> | null);
const empty: Thread = { draft:'', log:[], values:{}, options:[], selected:0 };
type Threads = Record<string, Thread>;
const Context = createContext<{threads:Threads; update:(key:string, patch:Patch)=>void} | null>(null);

// Only this mounted, authorized workspace owns the simulation. No browser cache of report or voice data.
export function Conversations({children}: {children: ReactNode}) {
  const [threads,set] = useState<Threads>({});
  const update=useCallback((key:string, patch:Patch)=>set(old=>{
    const current=old[key] ?? empty;
    const changes=typeof patch==='function' ? patch(current) : patch;
    return changes ? {...old,[key]:{...current,...changes}} : old;
  }),[]);
  return <Context.Provider value={{threads,update}}>{children}</Context.Provider>;
}

export function useHasUnsent() {
  const store=useContext(Context);
  return Object.values(store?.threads ?? {}).some(t=>t.draft || t.interrupted);
}

type Verdict = 'accept'|'decline';
function decide(thread:Thread, source:string, verdict:Verdict):Partial<Thread> {
  const selected=thread.options[thread.selected];
  if(!selected) return {notice:'还没有待采用的建议。'};
  const clear={options:[],selected:0};
  if(verdict==='decline') return {...clear,notice:'已放弃这次建议。'};
  if(selected.source!==source) return {...clear,notice:'这条建议已过期，请按当前版本重新提问。'};
  return {...clear,values:selected.values,basis:source,notice:'已采用到预览，未保存。'};
}

export function useThread({actor,brand,work,platform,node,field,source}: Scope) {
  const store = useContext(Context);
  const key = JSON.stringify([actor,brand,work,platform,node,field]);
  const update=store?.update;
  const change=useCallback((patch:Patch)=>update?.(key,patch),[update,key]);
  if (!store) throw Error('Missing conversations');
  const current=store.threads[key] ?? empty;
  const selected=current.options[current.selected];
  const stale=!!selected && selected.source!==source;
  const values=current.basis && current.basis!==source ? {} : current.values;
  const thread={...current,values,proposed:stale ? undefined : selected?.values};
  return {key,source,thread,stale,change,choose:(verdict:Verdict)=>change(latest=>decide(latest,source,verdict))};
}

type Conversation = ReturnType<typeof useThread>;
type Answer = {reply:string; options?:Values[]; proposal?:Values; values?:Values; verdict?:Verdict};
type Props = {
  chat: Conversation; role: string; subject: string; intro: string; quick: string[]; material: string;
  answer: (text:string) => Answer | Promise<Answer>;
  selector?: ReactNode; children?: ReactNode; placeholder?: string;
};
export function CoachPanel(props: Props) {
  return <ConversationPanel key={props.chat.key} {...props}/>;
}

export function Decision({chat,voice=false}: {chat: Conversation; voice?: boolean}) {
  const {thread,change,choose,stale}=chat;
  if (!thread.options.length) return null;
  return <div className={s.actions}>
    {stale ? <span>原版本已变化，这条建议已过期。</span> : thread.options.length>1 &&
      thread.options.map(({values},i)=><button key={i} aria-pressed={i===thread.selected} onClick={()=>change({selected:i})}>
        {values.label ?? values.text ?? '方案 '+(i+1)}</button>)}
    <button className={s.primary} onClick={()=>choose('accept')}>
      {voice?'就用这版（仅预览）':'采用到预览'}</button>
    <button onClick={()=>choose('decline')}>{voice?'不改了':'不用'}</button>
  </div>;
}

function ConversationPanel({chat,role,subject,intro,quick,material,answer,selector,children,placeholder}:Props) {
  const {thread,change,source}=chat;
  const {draft,log,interrupted,pending}=thread;
  const list=useRef<HTMLDivElement>(null);
  const timer=useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Leaving a node pauses its simulation. A late Promise cannot finish a cancelled or replaced request.
  useEffect(()=>()=> {
    clearTimeout(timer.current);
    change(t=>t.pending ? {pending:undefined} : null);
  },[change,source]);
  useEffect(()=>{ if(list.current) list.current.scrollTop=list.current.scrollHeight; },[pending,log,thread.notice]);

  function send(text:string,typed=false) {
    const question=text.trim();
    if (pending || !question) return;
    if (!navigator.onLine) { change({notice:'网络不可用，恢复连接后可重试。'}); return; }
    if (text.length>1000) { change({notice:'每次最多 1000 字，请缩短后再发。'}); return; }
    const id=crypto.randomUUID();
    change({...(typed && {draft:''}),pending:{question,id,source},interrupted:question,notice:undefined});
    timer.current=setTimeout(async()=>{
      try {
        if(!navigator.onLine) throw Error('offline');
        const result=await answer(question);
        if(!navigator.onLine) throw Error('offline');
        change(t=>{
          if(t.pending?.id!==id) return null;
          const choices=result.options ?? (result.proposal && [result.proposal]);
          return {pending:undefined,interrupted:undefined,notice:undefined,
            log:[...t.log,{question,reply:result.reply}],
            ...(choices && {options:choices.map(values=>({source,values})),selected:0}),
            ...(result.values && {values:result.values,basis:source}),
            ...(result.verdict && decide(t,source,result.verdict))};
        });
      } catch {
        change(t=>t.pending?.id===id ? {pending:undefined,notice:'回复中断，可恢复本次提问。'} : null);
      }
    },550);
  }
  return <aside className={s.panel} aria-label="AI 教练">
    <header><Feather size={18}/><strong>AI 教练</strong><small>{role}</small><span>{subject}</span></header>
    <div className={s.log} role="log" ref={list}>
      <p>{intro}</p>
      {log.map(({question,reply},i)=><div key={i}><p className={s.mine}>{question}</p><p>{reply}</p></div>)}
      {pending && <><p className={s.mine}>{pending.question}</p><p role="status">正在准备模拟回复…</p></>}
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
        {pending ? <button aria-label="取消回复" onClick={()=>{clearTimeout(timer.current);change({pending:undefined});}}><Square size={14}/></button>
          : <button aria-label="发送" disabled={!draft.trim() || !!interrupted} onClick={()=>send(draft,true)}><ArrowUp size={18}/></button>}
      </footer>
    </div>
  </aside>;
}
