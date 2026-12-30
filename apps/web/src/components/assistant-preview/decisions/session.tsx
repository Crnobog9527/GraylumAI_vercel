/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import { useEffect, useRef, type ReactNode } from 'react';
import { CoachPanel, useThread, type Values } from '../panel';
import type { Scene } from './discussion';
import s from './session.module.css';

export type Scope=Parameters<typeof useThread>[0];
type Props={
  scope:Scope; scene:Scene; role:string; onBack:()=>void;
  children?:ReactNode; extra?:ReactNode; onConfirm?:(items:Values[])=>void;
};

// All context and sample responses come from the host. This panel has no account or data client.
export function Session({scope,scene,role,onBack,children,extra,onConfirm}:Props) {
  const chat=useThread({...scope,selection:scene.multi?'multiple':'single'});
  const {thread,change,source,stale}=chat;
  const {options,selected,history,highlight,accepted}=thread;
  const left=useRef<HTMLDivElement>(null);
  const busy=!!thread.pending || !!thread.interrupted;
  const picked=selected.map(i=>options[i].values);
  const ready=!busy && !stale && !!picked.length && !picked.some(p=>p.disabled);
  const initial=scene.initial;
  function reset() {
    change({options:initial.map(values=>({source,values})),selected:[],history:[],highlight:undefined,
      accepted:undefined,notice:undefined});
  }
  useEffect(()=>{
    change(t=>t.history===undefined?{options:initial.map(values=>({source,values})),history:[]}:null);
  },[change,source,initial]);
  useEffect(()=>{
    const focus=left.current?.querySelector('[data-highlight=true]');
    if(focus) focus.scrollIntoView({block:'nearest'});
    else if(left.current) left.current.scrollTop=0;
  },[options,highlight,chat.key]);

  function answer(q:string) {
    const all=options.map(o=>o.values);
    const result=scene.respond(q,all,picked);
    const extra=result.add;
    const choices=result.replace ?? (extra && [...extra,...all.filter(v=>!extra.some(e=>e.id===v.id))]);
    return {reply:result.reply,options:choices,highlight:result.highlight??extra?.[0]?.id};
  }
  function confirm() {
    if(!ready || accepted) return;
    change(t=>t.pending || t.accepted ? null : {accepted:picked,basis:source,notice:'仅确认想法，未保存，还没生效。'});
    onConfirm?.(picked);
  }
  return <div className={s.dialog}>
    <header className={s.head}><h2>{scene.title}</h2><span>方案预览 · 还没生效</span>
      <button aria-label="返回" onClick={onBack}>×</button></header>
    <div className={s.body}>
      <div className={s.left} ref={left} aria-label="方案">
        {children}
        <div className={s.context}>{scene.context}{extra}</div>
        {stale ? <p role="alert">依据已变化，原方案已过期。<button onClick={reset}>重新预览</button></p> :
          <div className={s.list} aria-label={scene.multi?'可多选':'选一个'}>
            {options.map(({values:v},i)=><button key={v.id} aria-pressed={selected.includes(i)}
              data-highlight={highlight===v.id} disabled={busy || !!v.disabled || !!accepted}
              onClick={()=>chat.toggle(i)}>
              <span aria-hidden>{selected.includes(i)?'✓':scene.multi?'□':'○'}</span>
              <span><b>{v.label}</b><small>{v.reason}</small>{v.detail && <small>{v.detail}</small>}
                {v.disabled && <em>{v.disabled}</em>}</span>
            </button>)}
            {!options.length && <p>可以点右边的快捷问法，也可以自己说。</p>}
          </div>}
      </div>
      {!stale && <CoachPanel chat={chat} role={role} subject={scene.multi?'可多选':'都不满意就聊聊'}
        material={scene.context} intro={scene.intro} quick={scene.quick} answer={answer} placeholder={scene.placeholder}/>}
    </div>
    <footer className={s.foot}>
      {accepted ? <><span role="status">已确认 {accepted.length} 项意图 · 还没生效</span>
        <button onClick={()=>change({accepted:undefined,notice:'已撤回确认，原数据不变。'})}>撤回确认</button></> :
        <>
          {history?.length ? <button disabled={busy||stale} onClick={chat.restore}>撤回上个条件</button>:null}
          <span>{busy?'请先完成或取消提问':!picked.length?'先在左边选'+(scene.multi?'一项或多项':'一项'):'已选 '+picked.length+' 项'}</span>
          <button className={s.primary} disabled={!ready} onClick={confirm}>确认想法</button>
        </>}
      <button onClick={onBack}>先不定</button>
    </footer>
  </div>;
}
