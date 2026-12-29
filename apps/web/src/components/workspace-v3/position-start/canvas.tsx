/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Check, ChevronDown, Sparkles } from 'lucide-react';
import s from './position.module.css';

const titles = ['了解你', '诊断与平台对标', '定位与执行方案', '完整报告', '第一个月'];
const prompts = [
  '先填账号目标和想做的内容。每项都可以回头改。',
  '看看人群和平台是否匹配，再核对对标资料的来源。',
  '方向适合你现有的时间和条件吗？可以回到第一步修改。',
  '先看摘要，核对人群、方向和第一条选题。展开目录可以逐项查看。',
  '先选平台账号，确认首月目标后，再决定是否采用安排。',
];
const summaries = ['从目标、内容和人群开始', '主攻哪个平台，可以学谁', '做什么，怎么开始', '先看摘要，再读全文', '定稿后安排第一个月'];

type Props = {
  interview?: 'active' | 'confirmed';
  current: number; nodes: (ReactNode | ((active: boolean) => ReactNode))[]; coach?: ReactNode; actions?: ReactNode | ((active: number) => ReactNode);
  simulation?: boolean; planPending?: boolean; results?: (string | null | undefined)[]; complete?: boolean;
};

export function PositionCanvas({ interview, current, nodes, coach, actions, simulation, planPending, results, complete }: Props) {
  const [all, expand] = useState(false);
  const [focus, setFocus] = useState<number | null>(null);
  const active = focus && nodes[focus - 1] ? focus : current;
  // The simulated preview remounts on each visit. Looking back never clears completed steps.
  const [furthest, setFurthest] = useState(current);
  const preview = simulation && current === 2;
  const reached = preview ? furthest : current;
  const lookingBack = preview && active < reached;
  const prompt = interview && active < current ? (current === 4 ? '正在回看已确认的笔记。' : '如需更正，返回当前步骤告诉教练，再核对新建议。')
    : interview && active === 4 ? '先核对诊断和建议。生成完整报告和定稿都需要你确认。'
    : interview && active === 3 ? '方向适合你现有的时间和条件吗？需要更正时请告诉教练。'
    : active === 5 && planPending ? '目标已确认，看看第一个月怎么安排。' : prompts[active - 1];
  const done = interview === 'confirmed' ? 1 : complete ? titles.length : reached - 1;
  function select(step: number | null) {
    setFocus(step);
    if (preview && step !== null) setFurthest(previous => Math.max(previous, step));
  }
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('workspace-position-step', { detail: { current: active, done } }));
  }, [active, done]);
  useEffect(() => () => {
    // A replacement canvas may already be showing when the previous canvas's effects clean up.
    if (!document.querySelector('[data-position-step]')) {
      window.dispatchEvent(new CustomEvent('workspace-position-step', { detail: null }));
    }
  }, []);
  return <div className={s.flow} data-position-step={active}>
    <div className={s.track}>
      <div className={s.modes} role="group" aria-label="画布展开方式">
        <button type="button" aria-pressed={!all} onClick={() => expand(false)}>只展开当前</button>
        <button type="button" aria-pressed={all} onClick={() => expand(true)}>全部展开</button>
      </div>
      {titles.map((title, index) => {
        const step = index + 1;
        const open = all || step === active;
        const body = nodes[index];
        const hint = !open || !body ? results?.[index] || (step <= done ? '已确认' : summaries[index]) : null;
        const label = <><b>{title}</b>{hint && <small className={s.hint}>{hint}</small>}</>;
        return <div className={s.row} key={title} data-phase={step === active ? 'active' : step <= done ? 'done' : 'later'}>
          <div className={s.rail} aria-hidden="true">
            <span>{step <= done ? <Check size={16} /> : step}</span>
          </div>
          <div className={s.node}>
            {body ? <button className={s.nodeTitle} type="button" aria-expanded={open} aria-current={step === active ? 'step' : undefined}
              onClick={() => { select(step); if (step === active && all) expand(false); }}>
              {label}{step === active && <span>{interview === 'confirmed' ? '已确认' : step <= done ? '回看' : '进行中'}</span>}
              <ChevronDown size={15} aria-hidden="true" />
            </button> : <div className={s.nodeTitle}>{label}</div>}
            {body && <div hidden={!open} className={s.nodeBody}>{typeof body === 'function' ? body(active === step) : body}</div>}
          </div>
        </div>;
      })}
    </div>
    <aside className={s.dock} aria-label="定位教练">
      <header><i><Sparkles size={14} /></i><b>AI 教练</b><small>{active} / 5</small></header>
      <div className={s.dockBody}>
        <small>{simulation ? '模拟报告，内容不是真实分析' : interview === 'confirmed' ? '第一步已确认' : interview ? titles[active - 1] : '填写指引'}</small>
        {(interview ? active === current : active === 1) && coach ? coach : <p className={s.bubble}>{prompt}</p>}
        {(preview ? lookingBack : active !== current) && <button type="button"
          className={lookingBack ? s.primary : s.modify}
          onClick={() => select(preview ? reached : null)}>返回当前步骤</button>}
        {nodes[active] && active < 5 && <button type="button" className={preview && !lookingBack ? s.primary : s.modify}
          onClick={() => select(active + 1)}>查看{titles[active]}</button>}
      </div>
      {actions && <div className={s.dockActions}>{typeof actions === 'function' ? actions(active) : actions}</div>}
    </aside>
  </div>;
}

export type LocalFacts = { goal: string; topic: string; audience: string; platform: string; reference: string; limits: string; resources: string };
export function localResults(f: LocalFacts, published: boolean) {
  return [f.topic + ' · ' + f.platform, '主平台 · ' + f.platform, '给' + f.audience + '做「' + f.topic + '」',
    published ? '模拟 · 已定稿' : '模拟 · 预览'];
}

export function localNodes(f: LocalFacts, published: boolean) {
  const sections = [
    ['目标', f.goal], ['赛道与内容', f.topic], ['人群', f.audience], ['平台', f.platform],
    ['对标', f.reference], ['投入与限制', f.limits], ['已有条件', f.resources],
  ];
  return [
    <div key="answers">{sections.map(([title, value]) => <p key={title}><b>{title}</b> · {value}</p>)}</div>,
    <div key="diagnosis"><h3>模拟诊断</h3>
      <p>你的目标是「{f.goal}」。先在 {f.platform} 面向「{f.audience}」验证「{f.topic}」这个方向。</p>
      <p>对标参考 · {f.reference}。仅来自你的填写，未联网核实。</p>
    </div>,
    <div key="plan"><h3>给{f.audience}做「{f.topic}」</h3>
      <p>已有条件 · {f.resources}</p><p>投入与限制 · {f.limits}</p>
      <p>第一条先回答这群人最常问的一个问题，发布后看反馈，再决定下一条改什么。</p>
    </div>,
    <div key="brief">
      <small>模拟 · {published ? '已定稿' : '预览'}</small>
      <div className={s.brief}>
        <h3>30 秒看懂</h3>
        <p className={s.statement}>在 {f.platform} 上，为{f.audience}做「{f.topic}」。</p>
        <p>第一条选题 · {f.topic.slice(0, 120)}</p>
      </div>
      <details><summary>目录与完整报告</summary>
        <ol>{sections.map(([title]) => <li key={title}>{title}</li>)}</ol>
        {sections.map(([title, value]) => <div key={title}><h4>{title}</h4><p>{value}</p></div>)}
      </details>
    </div>,
  ];
}
