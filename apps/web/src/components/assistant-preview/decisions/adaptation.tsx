/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useEffect, useState } from 'react';
import { useThread } from '../panel';
import { adapt, sampleAnswer } from './fields';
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
  const [applied,setApplied]=useState<string>();
  const remaining=required.filter(i=>!answers[fields[i][0]]).length;
  if(applied===scope.source) return <section className={s.menu}>
    <h1>{scope.platform} 适配方案生效了（模拟）</h1>
    <p>仅预览，未保存到账号。以下是这次的方案。</p>
    <dl className={s.fields}>{fields.map(([key,base])=>
      <div key={key}><dt>{key}</dt><dd>{answers[key]??base}{!answers[key] && '（建议）'}</dd></div>)}</dl>
    <p>还没有要调的作品。之后可用数据校准。</p>
    <button autoFocus onClick={onBack}>好了</button>
  </section>;
  const active=index??0;
  const field=fields[active];
  const scene=index===null ? {
    title:scope.platform+' 的适配方案',intro:'4 件都定了，再看一眼其他几项，没问题就点「让方案生效」。',context:'',
    initial:[],quick:[],respond:async()=>({reply:'想改哪一项？点左边那一项的「聊聊」。'}),
  } : adapt(scope.platform,field,evidence[index%evidence.length],reasons[index%reasons.length],required.includes(index));
  function input(text:string) {
    if(index===null) return false;
    const answer=sampleAnswer(field,text);
    if(answer.kind==='postpone' && answers[field[0]]) {
      const values=Object.fromEntries(Object.entries(answers).filter(([key])=>key!==field[0]));
      change({basis:scope.source,values});
    }
    if(answer.kind!=='choose') return false;
    const values={...answers,[field[0]]:answer.value};
    change({basis:scope.source,values});
    focus(required.find(i=>!values[fields[i][0]])??null);
    return true;
  }
  return <Session scope={{...scope,field:'adaptation',inputKey:index===null?'done':field[0]}} scene={scene} role="运营总监" onBack={onBack} onAnswer={input}
    actions={disabled=><>
      <span>取消保留草稿。{index!==null && answers[field[0]] && '输入「先不定」撤回当前项。'}</span>
      {remaining>0 && <span>还有 {remaining} 件没定，会先按建议来</span>}
      <button className={s.primary} disabled={disabled} onClick={()=>setApplied(scope.source)}>让方案生效</button>
    </>}>
    <div className={s.fields}>{fields.map(([key,base],i)=>
      <button key={key} aria-pressed={i===index} onClick={()=>focus(i)}>
        <span>{key} · {answers[key]??base}<small>{answers[key]?'你定的':required.includes(i)?'要你定':evidence[i%evidence.length]}</small></span>
        <small>{index===i?'正在聊':'聊聊'}</small>
      </button>)}</div>
  </Session>;
}
