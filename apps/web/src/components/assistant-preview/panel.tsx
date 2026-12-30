/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, Feather, Square } from 'lucide-react';
import { coachPreviewEnabled } from '@/lib/site-config';
import s from './panel.module.css';

export const previewOn = coachPreviewEnabled();

type Scope = {
  selection?: 'single'|'multiple'; actor: string; brand: string; work: string; platform: string; node: string; field: string; source: string };
type Exchange = { question: string; reply: string };
export type Values = Record<string,string>;
type Suggestion = { source:string; values:Values };
type Thread = {
  draft:string; log:Exchange[]; interrupted?:string; values:Values; basis?:string;
  history?:{question:string;options:Suggestion[];selected:number[]}[]; highlight?:string;
  pending?:{id:string; question:string; source:string};
  options:Suggestion[]; selected:number[]; accepted?:Values[]; notice?:string;
};
type Patch = Partial<Thread> | ((current:Thread)=>Partial<Thread> | null);
const empty: Thread = { draft:'', log:[], values:{}, options:[], selected:[] };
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
  const clear={options:[],selected:[]};
  if(verdict==='decline') return {...clear,notice:'已放弃这次建议。'};
  const picked=thread.selected.map(i=>thread.options[i]);
  if(!picked.length || picked.some(item=>!item || item.values.disabled)) return {notice:'还没有待采用的建议。'};
  if(picked.some(item=>item.source!==source)) return {...clear,notice:'这条建议已过期，请按当前版本重新提问。'};
  return {...clear,accepted:picked.map(item=>item.values),values:picked[0].values,basis:source,notice:'已采用到预览，未保存。'};
}

function suggestions(current:Thread, choices:Values[], source:string, selection:Scope['selection']) {
  const options=choices.map(values=>({source,values}));
  if(!selection && options.length===1) return {options,selected:[0]};
  const id=(v:Values)=>v.id ?? v.text ?? v.label;
  const keep=current.selected.map(i=>current.options[i]).filter(item=>item?.source===source).map(item=>id(item.values));
  const selected=choices.flatMap((v,i)=>!v.disabled && id(v) && keep.includes(id(v)) ? [i] : []);
  return {options,selected:selection==='multiple'?selected:selected.slice(0,1)};
}

export function useThread({actor,brand,work,platform,node,field,source,selection}: Scope) {
  const store = useContext(Context);
  const key = JSON.stringify([actor,brand,work,platform,node,field]);
  const update=store?.update;
  const change=useCallback((patch:Patch)=>update?.(key,patch),[update,key]);
  if (!store) throw Error('Missing conversations');
  const current=store.threads[key] ?? empty;
  const selected=current.options[current.selected[0]];
  const stale=current.options.some(item=>item.source!==source);
  const values=current.basis && current.basis!==source ? {} : current.values;
  const accepted=current.basis===source ? current.accepted : undefined;
  function toggle(index:number) {
    change(t=>{
      const option=t.options[index];
      if(!option || option.source!==source || option.values.disabled || t.interrupted || t.pending) return null;
      const selected=t.selected.includes(index) ? t.selected.filter(i=>i!==index) :
        selection==='multiple' ? [...t.selected,index] : [index];
      return {selected,notice:undefined};
    });
  }
  const thread={...current,values,accepted,proposed:stale ? undefined : selected?.values};
  function restore() {
    change(t=>{
      const last=t.history?.at(-1);
      if(!last || t.pending || t.interrupted || stale) return null;
      const options=last.options;
      const retained=suggestions(t,options.map(o=>o.values),source,selection).selected;
      return {options,selected:retained,history:t.history?.slice(0,-1),accepted:undefined,
        highlight:undefined,notice:'已撤回「'+last.question+'」，请核对选择。'};
    });
  }
  return {key,source,thread,stale,change,selection,toggle,restore,
    choose:(verdict:Verdict)=>change(latest=>latest.pending || latest.interrupted ? null : decide(latest,source,verdict))};
}

type Conversation = ReturnType<typeof useThread>;
type Answer = {reply:string; highlight?:string; options?:Values[]; proposal?:Values; values?:Values; verdict?:Verdict};
type Props = {
  chat: Conversation; role: string; subject: string; intro: string; quick: string[]; material: string;
  answer: (text:string) => Answer | Promise<Answer>;
  selector?: ReactNode; children?: ReactNode; placeholder?: string;
};
export function CoachPanel(props: Props) {
  return <ConversationPanel key={props.chat.key} {...props}/>;
}

export function Decision({chat,voice=false}: {chat: Conversation; voice?: boolean}) {
  const {thread,toggle,choose,stale}=chat;
  if (!thread.options.length) return null;
  return <div className={s.actions}>
    {stale ? <span>原版本已变化，这条建议已过期。</span> : (chat.selection || thread.options.length>1) &&
      thread.options.map(({values},i)=><button key={i}
        disabled={!!values.disabled || !!thread.interrupted} aria-pressed={thread.selected.includes(i)} onClick={()=>toggle(i)}>
        {values.label ?? values.text ?? '方案 '+(i+1)}</button>)}
    <button className={s.primary} disabled={!thread.selected.length || !!thread.interrupted} onClick={()=>choose('accept')}>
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
            highlight:result.highlight,
            ...(choices && chat.selection && {
              history:[...(t.history??[]),{question,options:t.options,selected:t.selected}],
              accepted:undefined,
            }),
            log:[...t.log,{question,reply:result.reply}],
            ...(choices && suggestions(t,choices,source,chat.selection)),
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
