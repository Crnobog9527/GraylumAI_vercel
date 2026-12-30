/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { CoachPanel, Decision, useThread } from '../../assistant-preview/panel';
import s from './review.module.css';

export function ReportCoach({actor,brand,work,platform,source,body,version,index,select}:{
  actor:string; brand:string; work:string; platform:string; source:string; body:string; version:number;
  index:number; select:(index:number)=>void;
}) {
  const chapters=body.trim().split(/(?=^#{1,3} +)/m).filter(part=>part.trim()).map((part,i)=>{
    const heading=part.match(/^#{1,3} +(.+)/);
    return {title:heading?.[1] ?? (i?'补充说明':'报告摘要'), text:part.slice(heading?.[0].length).trim()};
  });
  const chat=useThread({actor,brand,work:JSON.stringify([work,source]),platform,node:'report',field:String(index),source});
  const chapter=chapters[index];
  if(!chapter) return null;
  const {values,proposed}=chat.thread;
  const original=values.text ?? chapter.text;
  const topic='第 '+version+' 版 · '+chapter.title;
  function answer(text:string) {
    if (/变现|收入/.test(text)) {
      const reference=chapters.find(c=>/变现|收入|成交/.test(c.title+' '+c.text));
      if(!reference) return {reply:'这版报告没有变现依据。可以先补充产品和客人通常怎么下单。'};
      return {reply:'这版的依据是「'+reference.text.slice(0,150)+'」。可以把变现拆成展示产品、回应顾虑和说明下单方式三步，先看哪一步收到咨询。'};
    }
    const fact=original.split(/[。！？\n]/).find(Boolean)?.slice(0,130);
    if (!fact) return {reply:'这一章还没有足够的内容。'};
    if (/为什么|理由|依据|解释/.test(text)) return {reply:'本章提到「'+fact+'」。建议先围绕这件事展示一个真实过程，方便读者判断是否适合自己。'};
    if (/改|具体|写|展开|缩短/.test(text)) {
      const next=/短/.test(text) ? fact+'。' : original+'\n下一条就拍「'+fact+'」。先展示结果，再演示一个关键步骤，最后请观众说说卡在哪一步。';
      return {reply:'我整理了一份修改建议。仅供预览，原报告不变。',proposal:{text:next}};
    }
    return {reply:'你问的是「'+text.slice(0,60)+'」。本章能核实的是「'+fact+'」。可以再问原因，或让我写得更具体。'};
  }
  return <CoachPanel chat={chat} role="运营总监" subject={topic} material={'只参考当前授权的第 '+version+' 版。'}
    intro="想了解哪一章？可以问原因，也可以先看改写建议。" quick={['为什么这样建议？','写得更具体','变现部分再展开']} answer={answer}
    selector={
    <label className={s.chapter}>当前章节
      <select value={index} onChange={e=>select(Number(e.target.value))}>
        {chapters.map((c,i)=><option value={i} key={i}>{c.title}</option>)}
      </select>
    </label>}>
    {(proposed || values.text) && <div className={s.changes}>
      {proposed && <del>{original}</del>}
      <ins>{proposed?.text ?? values.text}</ins>
    </div>}
    <Decision chat={chat}/>
    {!proposed && values.text && <button onClick={()=>chat.change({values:{},notice:'预览已改回原文。'})}>改回原文</button>}
  </CoachPanel>;
}
