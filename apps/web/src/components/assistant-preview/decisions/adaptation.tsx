/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useEffect, useState } from 'react';
import { useThread } from '../panel';
import { adapt, needsExplanation } from './fields';
import { Session, type Scope } from './session';
import s from './session.module.css';

type Props={scope:Scope; fields:string[][]; evidence:string[]; reasons:string[]; onBack:()=>void};
const required=[0,1,2,3];

export function Adaptation({scope,fields,evidence,reasons,onBack}:Props) {
  const {thread,change}=useThread({...scope,field:'answers'},fields.map(f=>f[0]));
  const answers=thread.values;
  useEffect(()=>{
    if(thread.basis!==scope.source) change({basis:scope.source,values:answers});
  },[answers,change,scope.source,thread.basis]);
  const [index,focus]=useState<number|null>(()=>required.find(i=>!answers[fields[i][0]])??null);
  const active=index??0;
  const field=fields[active];
  const scene=index===null ? {
    title:scope.platform+' 的适配方案',intro:'4 件都定了，看看其他几项还有没有要改的。',context:'',
    initial:[],quick:[],respond:async()=>({reply:'想改哪一项？点左边那一项的「聊聊」。'}),
  } : adapt(scope.platform,field,evidence[index%evidence.length],reasons[index%reasons.length],required.includes(index));
  function input(text:string) {
    if(index===null || needsExplanation(text)) return false;
    const values:Record<string,string>={...answers,[field[0]]:text.includes('换个打法')?field[3]:text};
    change({basis:scope.source,values});
    focus(required.find(i=>!values[fields[i][0]])??null);
    return true;
  }
  return <Session scope={{...scope,field:'adaptation',inputKey:index===null?'done':field[0]}} scene={scene} role="运营总监" onBack={onBack} onAnswer={input}>
    <div className={s.fields}>{fields.map(([key,base],i)=>
      <button key={key} aria-pressed={i===index} onClick={()=>focus(i)}>
        <span>{key} · {answers[key]??base}<small>{answers[key]?'你定的':required.includes(i)?'要你定':evidence[i%evidence.length]}</small></span>
        <small>{index===i?'正在聊':'聊聊'}</small>
      </button>)}</div>
  </Session>;
}
