/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, Feather } from 'lucide-react';
import { coachPreviewEnabled } from '@/lib/site-config';
import s from './panel.module.css';

export const previewOn = coachPreviewEnabled();

type Scope = {
  inputKey?:string; selection?: 'single'|'multiple';
  actor: string; brand: string; work: string; platform: string; node: string; field: string; source: string };
type Exchange = { prompt?:string; question: string; reply: string };
export type Values = Record<string,string>;
type Suggestion = { source:string; values:Values };
type Thread = {
  inputs?:Record<string,{draft:string;failedQuestion?:string}>;
  draft:string; log:Exchange[]; failedQuestion?:string; values:Values; basis?:string;
  highlight?:string;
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

type Verdict = 'accept'|'decline';
function decide(thread:Thread, source:string, verdict:Verdict):Partial<Thread> {
  const clear={options:[],selected:[]};
  if(verdict==='decline') return {...clear,notice:'已放弃这次建议。'};
  const picked=thread.selected.map(i=>thread.options[i]);
  if(!picked.length || picked.some(item=>!item || item.values.disabled)) return {notice:'还没有待采用的建议。'};
  if(picked.some(item=>item.source!==source)) return {...clear,notice:'这条建议已过期，请按当前版本重新提问。'};
  return {...clear,accepted:picked.map(item=>item.values),values:picked[0].values,basis:source,notice:'已采用到预览，未保存。'};
}

function suggestions(current:Thread, choices:Values[], source:string, selection:Scope['selection'], auto?:string, clear?:boolean) {
  const options=choices.map(values=>({source,values}));
  if(!selection && options.length===1) return {options,selected:[0]};
  const id=(v:Values)=>v.id ?? v.text ?? v.label;
  if(clear) return {options,selected:[]};
  const added=choices.findIndex(v=>!v.disabled && auto && v.id===auto);
  if(added>=0 && selection!=='multiple') return {options,selected:[added]};
  const keep=current.selected.map(i=>current.options[i]).filter(item=>item?.source===source).map(item=>id(item.values));
  if(added>=0) keep.push(auto!);
  const selected=choices.flatMap((v,i)=>!v.disabled && id(v) && keep.includes(id(v)) ? [i] : []);
  return {options,selected:selection==='multiple'?selected:selected.slice(0,1)};
}

export function useThread({actor,brand,work,platform,node,field,source,selection,inputKey}: Scope, answerFields?:string[]) {
  const store = useContext(Context);
  const key = JSON.stringify([actor,brand,work,platform,node,field]);
  const update=store?.update;
  // A continuous adaptation transcript has an independent composer for each field.
  const change=useCallback((patch:Patch)=>update?.(key,t=>{
    if(!inputKey) return typeof patch==='function'?patch(t):patch;
    const input=t.inputs?.[inputKey]??{draft:''};
    const delta=typeof patch==='function'?patch({...t,...input}):patch;
    if(!delta || !('draft' in delta || 'failedQuestion' in delta)) return delta;
    const {draft=input.draft,failedQuestion,...rest}=delta;
    return {...rest,inputs:{...t.inputs,[inputKey]:{draft,failedQuestion:'failedQuestion' in delta?failedQuestion:input.failedQuestion}}};
  }),[update,key,inputKey]);
  if (!store) throw Error('Missing conversations');
  const current=store.threads[key] ?? empty;
  const selected=current.options[current.selected[0]];
  const stale=current.options.some(item=>item.source!==source);
  const values=current.basis && current.basis!==source
    ? Object.fromEntries(Object.entries(current.values).filter(([name])=>answerFields?.includes(name)))
    : current.values;
  const accepted=current.basis===source ? current.accepted : undefined;
  function toggle(index:number) {
    change(t=>{
      const option=t.options[index];
      if(!option || option.source!==source || option.values.disabled || t.pending) return null;
      const selected=t.selected.includes(index) ? t.selected.filter(i=>i!==index) :
        selection==='multiple' ? [...t.selected,index] : [index];
      return {selected,notice:undefined};
    });
  }
  const thread={...current,...(inputKey && current.inputs?.[inputKey]),values,accepted,proposed:stale ? undefined : selected?.values};
  return {key,source,thread,stale,change,selection,toggle,
    choose:(verdict:Verdict)=>change(latest=>latest.pending ? null : decide(latest,source,verdict))};
}

type Conversation = ReturnType<typeof useThread>;
type Answer = {reply:string; auto?:string; clear?:boolean; highlight?:string; options?:Values[]; proposal?:Values; values?:Values; verdict?:Verdict};
type Props = {
  chat: Conversation; role: string; subject: string; intro: string; quick: string[]; onInput?:(text:string)=>boolean;
  answer: (text:string) => Answer | Promise<Answer>;
  children?: ReactNode; placeholder?: string;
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
        disabled={!!values.disabled} aria-pressed={thread.selected.includes(i)} onClick={()=>toggle(i)}>
        {values.label ?? values.text ?? '方案 '+(i+1)}</button>)}
    <button className={s.primary} disabled={!thread.selected.length} onClick={()=>choose('accept')}>
      {voice?'就用这版（仅预览）':'采用到预览'}</button>
    <button onClick={()=>choose('decline')}>{voice?'不改了':'不用'}</button>
  </div>;
}

function ConversationPanel({chat,role,subject,intro,quick,onInput,answer,children,placeholder}:Props) {
  const {thread,change,source}=chat;
  const {draft,log,failedQuestion,pending}=thread;
  const list=useRef<HTMLDivElement>(null);
  // The response belongs to its original thread, even after navigation.
  useEffect(()=>{ if(list.current) list.current.scrollTop=list.current.scrollHeight; },[pending,log,thread.notice,intro]);

  function send(text:string,typed=false) {
    const question=text.trim();
    if (pending || !question) return;
    if (!navigator.onLine) { change({failedQuestion:question,notice:'网络不可用。'}); return; }
    if(onInput?.(question)) {
      change(t=>({draft:typed?'':t.draft,notice:undefined,failedQuestion:undefined,
        log:[...t.log,{prompt:intro,question,reply:''}]}));
      return;
    }
    const id=crypto.randomUUID();
    change({...(typed && {draft:''}),pending:{question,id,source},failedQuestion:undefined,notice:undefined});
    setTimeout(async()=>{
      try {
        if(!navigator.onLine) throw Error('offline');
        const result=await answer(question);
        if(!navigator.onLine) throw Error('offline');
        change(t=>{
          if(t.pending?.id!==id) return null;
          const choices=result.options ?? (result.proposal && [result.proposal]);
          return {pending:undefined,failedQuestion:undefined,notice:undefined,
            highlight:result.highlight,
            ...(choices && chat.selection && {
              accepted:undefined,
            }),
            log:[...t.log,{prompt:onInput?intro:undefined,question,reply:result.reply}],
            ...(choices && suggestions(t,choices,source,chat.selection,result.auto,result.clear)),
            ...(result.values && {values:result.values,basis:source}),
            ...(result.verdict && decide(t,source,result.verdict))};
        });
      } catch {
        change(t=>t.pending?.id===id ? {pending:undefined,failedQuestion:question,notice:'没能发送。'} : null);
      }
    },550);
  }
  return <aside className={s.panel} aria-label="AI 教练">
    <header><Feather size={18}/><strong>AI 教练</strong><small>{role}</small><span>{subject}</span></header>
    <div className={s.log} role="log" ref={list}>
      {!onInput && <p>{intro}</p>}
      {log.map(({prompt,question,reply},i)=><div key={i}>
        {prompt && <p>{prompt}</p>}<p className={s.mine}>{question}</p>{reply && <p>{reply}</p>}
      </div>)}
      {onInput && <p>{intro}</p>}
      {pending && <><p className={s.mine}>{pending.question}</p><p role="status">正在回复…</p></>}
      {failedQuestion && draft.trim()!==failedQuestion && <p className={s.mine}>{failedQuestion}</p>}
      {thread.notice && <p role="status">{thread.notice}</p>}
      {!pending && <div className={s.actions}>{failedQuestion ?
        <button onClick={()=>send(failedQuestion,draft.trim()===failedQuestion)}>重试</button>
        : quick.map(q=><button key={q} onClick={()=>send(q)}>{q}</button>)}</div>}
    </div>
    <fieldset disabled={!!pending}>{children}</fieldset>
    <div className={s.composer}>
      <textarea aria-label="给教练发消息" value={draft} placeholder={placeholder ?? '也可以用自己的话说…'}
        onChange={e=>change({draft:e.target.value})} onKeyDown={e=>{
          if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();send(draft,true);}
        }}/>
      <footer>
        <button aria-label="发送" disabled={!!pending || !draft.trim()} onClick={()=>send(draft,true)}><ArrowUp size={18}/></button>
      </footer>
    </div>
  </aside>;
}
