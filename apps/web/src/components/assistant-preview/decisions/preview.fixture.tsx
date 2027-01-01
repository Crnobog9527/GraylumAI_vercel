/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useRef, useState } from 'react';
import { Conversations, previewOn, useThread } from '../panel';
import { Session, type Scope } from './session';
import { division, experiment, fork, jury, pillar, revision } from './samples/scenes';
import { goal, replan } from './discussion';
import { calendar } from './samples/calendar';
import { Adaptation } from './adaptation';
import { fields, instagram, evidence, suffixes } from './samples/fields';
import { PLATFORMS } from '../../workspace-v3/platforms';
import { profileField, type Profile } from './fields';
import { sample, sequences } from './samples';
import { num, status, type Basis } from './goals';
import s from './session.module.css';

const menu={rev:'修订定位报告',pillar:'加一个内容方向',plan:'改平台分工',jury:'这一章怎么改',fork:'换个角度，再做几条',
  hyp:'下一条验证什么',goal:'和教练商量目标',replan:'按剩下的时间重排',adapt:'平台适配',name:'账号名',bio:'账号简介'};
type Key=keyof typeof menu;
const chapters=[
  ['账号定位','主打不太甜的蛋糕','为家庭庆典做低糖蛋糕，展示制作过程','为家庭庆典做低糖蛋糕'],
  ['变现路径','接本地订单','本地定制单稳定后开周末课','先接单再开课'],
];
const brand='烘焙店';
const work='定制蛋糕的钱花在哪';
const identities=['TikTok','Instagram'];
const labels=['近期作品中，制作过程更能留下观众','只有两条，不能判断趋势','仅参考另一平台的题材，不代表本平台效果',
  '暂时没有本人的表现数据','你提过只有周末方便拍摄'];
function Proof({basis}:{basis:Basis}) {
  const [proof,set]=useState('');
  const t=status(basis);
  const linked=t.posts.find(p=>p.reach===t.peak && p.postedAt.startsWith('2026-12-01'));
  const highest=Math.max(1,...t.posts.map(p=>p.reach??0));
  return <>
    <div className={s.bars} aria-label="每条播放">{t.posts.slice(-8).map(p=><span key={p.id}>
      {p.reach===null?'未知':num(p.reach)}
      <i style={{height:p.reach===null?0:Math.max(1,p.reach/highest*44)}}/>{p.postedAt.slice(5,10)}</span>)}</div>
    {t.peak!==undefined && <details><summary>这条是怎么爆的</summary>
      {linked && basis.details[1].posts[0]?.id===linked.id && t.kind==='up' ?
        <p>合成关联作品《定制蛋糕的钱花在哪》 · 定价透明。第一句「先看切面，再看价格」。同一条在 Instagram 播放 900 次。不能据此认定原因。</p> :
        <p>这组只读到帖子，方向、第一句和同作品的其他平台表现未知。</p>}
      <label>模拟后台截图 <select value={proof} onChange={e=>set(e.target.value)}>
        <option value="">未提供或撤回</option><option>无法读取</option><option>合成示例</option>
      </select></label>
      <p>{proof==='合成示例'?'模拟 · 推荐 93%，搜索 3%，主页 3%，转发 1%':'流量来源未知'}</p>
    </details>}
  </>;
}

function PillarResult({scope}:{scope:Scope}) {
  const {thread}=useThread({...scope,node:'pillar',field:'pillar'});
  const direction=thread.accepted?.[0]?.label;
  return direction && <p role="status">模拟加上了：{direction}。未保存到账号。</p>;
}

export function Preview() {
  const [current,setCurrent]=useState<Key>();
  const [platform,setPlatform]=useState(identities[0]);
  const [scenario,setScenario]=useState('上涨');
  const [combined,setCombined]=useState(false);
  const [late,setLate]=useState(true);
  const [index,setIndex]=useState(0);
  const [limited,setLimited]=useState(false);
  const [origin,setOrigin]=useState<Profile['origin']>('已授权');
  const [denied,setDenied]=useState(false);
  const [actor,setActor]=useState('甲');
  const [revisionId,setRevision]=useState(1);
  const entry=useRef<Key|null>(null);
  if(!previewOn) return <p>未开启教练预览</p>;
  const k=current??'rev';
  const basis=sample(scenario);

  const scoped=['adapt','name','bio'].includes(k);
  const id=scoped?platform:k==='goal'?combined?'all':basis.platform:'TikTok';
  const scope:Scope={actor,brand,platform:id,node:k,work:k==='fork'||k==='hyp'?work:brand,
    field:k==='jury'?String(index):k==='goal'?scenario:k==='replan'?String(late):k==='plan'||k==='hyp'?String(limited):k,
    source:String(revisionId)};
  const profile:Profile={platform,origin,name:'阿宁',bio:platform==='TikTok'?'做不太甜的蛋糕，拆解定制过程':'记录家庭庆典，分享周末蛋糕课'};

  const scenes={
    rev:()=>revision('TikTok 客人故事共 3 条，比平时低 36%'),
    pillar:()=>pillar(basis.weekly.tiktok!),
    plan:()=>division({客人故事:limited?['Instagram']:['TikTok','Instagram'],过程揭秘:['TikTok','Instagram'],定价透明:['Instagram','X']},
      [...identities,'X']),
    jury:()=>jury(chapters[index]),
    fork:()=>fork(work,['一张定制蛋糕的明细单']),
    hyp:()=>experiment('《'+work+'》在 TikTok → 下一条《拆报价》',limited?null:'前两秒离开 58%，日常 44%'),
    goal:()=>goal(basis,combined),replan:()=>replan(calendar(late)),
    name:()=>profileField(profile,'name',suffixes),bio:()=>profileField(profile,'bio',suffixes),
  };
  function back() {
    setCurrent(undefined);
  }
  return <main className={s.stage} onKeyDown={e=>{
    if(e.key==='Escape' && !e.nativeEvent.isComposing && current) back();
  }}>
    <nav>
      <strong>阿宁的私房烘焙</strong>
      <span>合成样例 · 仅模拟，不会更改账号</span>
      <select aria-label="身份" value={actor} onChange={e=>setActor(e.target.value)}><option>甲</option><option>乙</option></select>
      <button onClick={()=>setDenied(!denied)}>{denied?'恢复权限':'撤权'}</button>
      {current && <button onClick={()=>setRevision(n=>n+1)}>模拟换版</button>}
      {k==='replan' && <button onClick={()=>setLate(!late)}>{late?'无漏发':'有漏发'}</button>}
      {k==='goal' && <select aria-label="平台" value={combined?'all':basis.platform}
        onChange={e=>setCombined(e.target.value==='all')}>
        <option value={basis.platform}>{PLATFORMS[basis.platform].name}</option>
        {(basis.facts.goal?.platforms.length??0)>1 && <option value="all">全部平台</option>}
      </select>}
      {k==='goal' && <select aria-label="阶段样例" value={scenario} onChange={e=>setScenario(e.target.value)}>
        {Object.keys(sequences).map(n=><option key={n}>{n}</option>)}</select>}
      {scoped && <select aria-label="平台" value={platform} onChange={e=>setPlatform(e.target.value)}>
        {identities.map(n=><option key={n}>{n}</option>)}</select>}
      {(k==='name'||k==='bio') && <select aria-label="来源" value={origin} onChange={e=>setOrigin(e.target.value as Profile['origin'])}>
        <option>已授权</option><option>手填</option><option>未授权</option></select>}
      {(k==='hyp'||k==='plan') && <button onClick={()=>setLimited(!limited)}>{limited?'恢复样例':k==='hyp'?'无目标稿':'仅剩一个平台'}</button>}
    </nav>
    {denied ? <p>无权读取当前品牌。</p> : <Conversations key={JSON.stringify([actor,origin])}>
      {current==='adapt' ? <Adaptation key={JSON.stringify([scope.brand,scope.platform])} scope={scope} onBack={back}
        fields={platform==='TikTok'?fields:instagram} evidence={evidence} reasons={labels}/> :
      current ? <Session key={JSON.stringify(scope)} scene={scenes[current]()} scope={scope}
        role={k==='hyp'?'分析师':k==='fork'?'选题策划':'运营总监'} onBack={back}
        extra={k==='goal'&&!combined?<Proof key={scenario} basis={basis}/>:null}>
        {k==='jury' && <select aria-label="章节" value={index} onChange={e=>setIndex(Number(e.target.value))}>
          {chapters.map(([title],i)=><option key={title} value={i}>{title}</option>)}</select>}
      </Session> : <section className={s.menu}>
        <h1>和教练商量方案</h1><p>从一件想调整的事开始。可以反复比较、提条件，确认只留在当前预览里。</p>
        <PillarResult scope={scope}/>
        {Object.entries(menu).map(([key,label])=><button key={key}
          ref={node=>{
            if(node && key===entry.current) {
              node.focus();
              entry.current=null;
            }
          }} onClick={()=>{
          entry.current=key as Key;
          setCombined(false);
          setIndex(0);
          setLimited(false);
          setCurrent(key as Key);
        }}>{label}<span aria-hidden>→</span></button>)}
      </section>}
    </Conversations>}
  </main>;
}
