/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { DataStory } from './DataStory';
import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { REPORT_DELIVERABLES } from './reportPaywallCopy';
import { COACH_SCENE_DELIVERABLES } from './coachScenePaywallCopy';
import type { PaywallScene } from './ReportPaywallDialog';
import s from './story.module.css';

function Jury({ debate }: { debate: boolean }) {
  return <>
    <div className={s.flow}>
      <div className={s.node}><div className={s.h}>你的报告 · 变现路径</div>1 月卖 30 分钟报税前资料梳理，2–4 月照常接咨询。</div>
      <div className={s.arr}><span>几位评审各自读完整份报告，互相看不到</span></div>
      <div className={s.r3}>
        <div className={s.node}><div className={s.h}>模型 A</div><p>2–4 月是你最忙的时候，接单会两头顾不上。</p></div>
        <div className={s.node}><div className={s.h}>模型 B</div><p>收费前要先确认事务所的规定，报告里没写。</p></div>
        <div className={s.node}><div className={s.h}>模型 C</div><p>“资料梳理”听不出买完能拿到什么。</p></div>
      </div>
      {debate && <>
        <div className={s.arr}><span>意见不一的地方，再辩论一轮</span></div>
        <div className={s.node}><b>C 说：</b>12 月就可以先收预约金。<b>A 反对：</b>规定没确认前不能收钱。<b>最后采纳 A。</b></div>
      </>}
      <div className={s.arr}><span>逐条裁决，写出修订稿</span></div>
      <div className={s.out + ' ' + s.node}><div className={s.h}>✓ 修订稿 · 这一章改了 3 处</div>
        <p><mark>先书面确认事务所规定</mark>；1 月卖 30 分钟报税前资料梳理，<mark>结束时给一页待办清单</mark>；<mark>2–4 月暂停接单</mark>。</p>
        <small>用不用修订稿，由你逐章决定</small></div>
    </div>
    <div className={s.vs}>
      <div className={s.node}><b>让一个 AI 扮演 3 个专家</b><p>其实是同一个大脑换了三种口气：它自己没发现的错，换个角色也发现不了，还容易互相附和。</p></div>
      <div className={s.node}><b>多模型专家评审团</b><p>不同的顶级大模型，擅长和盲点各不相同。交到你手上的，是被几位专家轮番挑过错、修正过的方案。</p></div>
    </div>
  </>;
}

function Compare() {
  return <>
    <div className={s.flow}>
      <div className={s.node}><div className={s.h}>你问</div>第一条视频的开头 3 秒怎么说？</div>
      <div className={s.arr}><span>同时发给几个模型，各答各的</span></div>
      <div className={s.r3}>
        <div className={s.node}><div className={s.h}>模型 A</div>“W-2 上有 20 多个格子，你只需要看懂 4 个。”</div>
        <div className={s.node + ' ' + s.out}><div className={s.h}>✓ 你选了 B</div>“去年花 400 块找人报税？今年先看完这张表。”</div>
        <div className={s.node}><div className={s.h}>模型 C</div>“第一次自己报税，最容易填错的是哪一格？”</div>
      </div>
      <div className={s.arr}><span>用选中的那个接着聊</span></div>
      <div className={s.node}><b>选定的回答会写进当前对话，</b>后面的追问都接得上。</div>
    </div>
    <p>✓ 不用来回切换，差别一眼看清<br/>✓ 你写好的内容还在，开通后回到这里就能对比</p>
  </>;
}

function Deliverables({ report }: { report: boolean }) {
  return <>
    {report ? <>
      <p>3 步信息都在，免费保留、可以导出。</p>
      <div className={s.chips3}>{['了解你', '诊断与平台对标', '定位与执行方案'].map(item => <span key={item}>✓ {item}</span>)}</div>
      <div className={s.why}><b>为什么问 ChatGPT 得不到？</b> 通用 AI 凭记忆给你一份“谁都适用”的建议；Graylum 先去平台抓取真实账号和数据，再只为你这个账号推导。</div>
    </> : <div className={s.node}>
      <div className={s.h}>《W-2 每一格是什么意思》卡在哪一步</div>
      {['被推荐', '点开', '看下去', '互动', '关注'].map((item, i) => <div key={item} className="grid min-h-7 grid-cols-[60px_1fr] items-center">
        {item}<i className="h-2 rounded-full" style={{ width: [92, 34, 61, 55, 48][i] + '%', background: i === 1 ? '#e88f78' : '#c7a460' }}/>
      </div>)}
      <p><b>问题在封面和标题：</b>看到的人不少，点开的太少。</p>
    </div>}
    <ol className={s.steps5}>{(report ? REPORT_DELIVERABLES : COACH_SCENE_DELIVERABLES).map(([title, detail, why], i) =>
      <li key={title}><i>{i + 1}</i><div><b>{title}</b>{detail}<em>{why}</em></div></li>)}</ol>
  </>;
}


const more = { data: '看复盘示例', jury: '看它怎么审一份报告', compare: '看它怎么对比', report: '看报告会给你什么', coach: '看它怎么复盘' };

export function PaywallStory({ scene, copy, debate }: {
  scene: PaywallScene; copy: { eyebrow: string; dossierTitle: string }; debate: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  return <aside className={s.story} data-story="" aria-label="功能介绍">
    <div className={s.eb}><span>{copy.eyebrow}</span>{scene !== 'report' && <span>示例</span>}</div>
    <h3>{scene === 'compare' ? copy.dossierTitle.split('，').map((phrase, i, phrases) =>
      <span key={phrase} style={{ display: 'inline-block' }}>{phrase}{i < phrases.length - 1 ? '，' : ''}</span>) : copy.dossierTitle}</h3>
    <button type="button" className={s.more} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? '收起' : more[scene]} <ChevronDown size={16}/>
    </button>
    <div className={s.detail} data-expanded={expanded}>
      {scene === 'data' ? <DataStory/> : scene === 'jury' ? <Jury debate={debate}/>
        : scene === 'compare' ? <Compare/> : <Deliverables report={scene === 'report'}/>}
    </div>
  </aside>;
}
