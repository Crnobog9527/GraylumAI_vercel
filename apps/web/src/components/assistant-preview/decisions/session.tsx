/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import { useEffect, useRef, type ReactNode } from 'react';
import { CoachPanel, useThread, type Values } from '../panel';
import type { Scene } from './discussion';
import s from './session.module.css';

export type Scope=Parameters<typeof useThread>[0];
type Props={
  scope:Scope; scene:Scene; role:string; onBack:()=>void;
  children?:ReactNode; extra?:ReactNode; onAnswer?:(text:string)=>boolean;
};

// All context and sample responses come from the host. This panel has no account or data client.
export function Session({scope,scene,role,onBack,children,extra,onAnswer}:Props) {
  const chat=useThread({...scope,selection:scene.multi?'multiple':'single'});
  const {thread,change,source,stale}=chat;
  const {options,selected,highlight,accepted}=thread;
  const left=useRef<HTMLDivElement>(null);
  const busy=!!thread.pending || !!thread.failedQuestion;
  const picked=selected.map(i=>options[i].values);
  const ready=!busy && !stale && !!picked.length && !picked.some(p=>p.disabled);
  const initial=scene.initial;
  useEffect(()=>{
    change(t=>t.basis!==source ? {options:initial.map(values=>({source,values})),selected:[],basis:source,
      pending:undefined,highlight:undefined,accepted:undefined,notice:undefined} : null);
  },[change,source,initial]);
  useEffect(()=>{
    const focus=left.current?.querySelector('[data-highlight=true]');
    if(focus) focus.scrollIntoView({block:'nearest'});
    else if(left.current) left.current.scrollTop=0;
  },[options,highlight,chat.key]);

  async function answer(q:string) {
    const all=options.map(o=>o.values);
    const result=await scene.respond(q,all,picked);
    const extra:Values[]|undefined=result.add?.map(v=>({...v,fresh:'新'}));
    const choices=result.replace ?? (extra && [...extra,...all.filter(v=>!extra.some(e=>e.id===v.id)).map(v=>({...v,fresh:''}))]);
    return {reply:result.reply,options:choices,highlight:result.highlight??extra?.[0]?.id,
      auto:extra?.length===1 ? extra[0].id : undefined,clear:result.split};
  }
  function confirm() {
    if(!ready || accepted) return;
    change(t=>t.pending || t.accepted ? null : {accepted:picked,basis:source,notice:'仅确认想法，未保存，还没生效。'});
  }
  return <div className={s.dialog}>
    <header className={s.head}><h2>{scene.title}</h2><span>方案预览 · 还没生效</span>
      <button aria-label="返回" onClick={onBack}>×</button></header>
    <div className={s.body}>
      <div className={s.left} ref={left} aria-label="方案">
        {children}
        <div className={s.context}>{scene.context}{extra}</div>
        {!stale && !onAnswer &&
          <div className={s.list} aria-label={scene.multi?'可多选':'选一个'}>
            {options.map(({values:v},i)=><button key={v.id} aria-pressed={selected.includes(i)}
              data-highlight={highlight===v.id} disabled={busy || !!v.disabled || !!accepted}
              onClick={()=>chat.toggle(i)}>
              <span aria-hidden>{selected.includes(i)?'✓':scene.multi?'□':'○'}</span>
              <span><b>{v.label} {v.fresh && <em>{v.fresh}</em>}</b><small>{v.reason}</small>
                {v.detail && (!v.total || selected.includes(i)) && <small>{v.detail}</small>}
                {v.disabled && <em>{v.disabled}</em>}</span>
            </button>)}
            {!options.length && <p>可以点右边的快捷问法，也可以自己说。</p>}
          </div>}
      </div>
      <CoachPanel chat={chat} role={role} subject={onAnswer?scene.title:scene.multi?'可多选':'都不满意就聊聊'}
        intro={scene.intro} quick={scene.quick} answer={answer} placeholder={scene.placeholder}
        onInput={onAnswer}/>
    </div>
    <footer className={s.foot}>
      {onAnswer ? null : accepted ? <><span role="status">已确认 {accepted.length} 项意图 · 还没生效</span>
        <button onClick={()=>change({accepted:undefined,notice:'已撤回确认，原数据不变。'})}>撤回确认</button></> :
        <>
          <span>{busy?'':!picked.length?'先在左边选'+(scene.multi?'一项或多项':'一项'):'已选 '+picked.length+' 项'}</span>
          <button className={s.primary} disabled={!ready} onClick={confirm}>确认想法</button>
        </>}
      <button onClick={onBack}>先不定</button>
    </footer>
  </div>;
}
