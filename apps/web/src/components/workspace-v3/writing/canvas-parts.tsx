/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { displayDate } from '../display-date';
import { useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Contact, Eye, Image, MessageCircle, Pin, Play, Sparkles, X } from 'lucide-react';
import { PLATFORMS } from '../platforms';
import type { Slot } from '../delivery/plan';
import { titleIdeas } from './model';
import c from './canvas.module.css';

const steps = [
  ['选题', '选题策划'], ['包装', '包装编辑'], ['稿子', '编剧'], ['分镜', '分镜师'],
  ['数字人口播', '数字人导演'], ['发布', '发布助理'], ['复盘', '数据分析师'],
] as const;

type Mode = { active: number; all: boolean; collapsed: number[]; select: (n: number) => void };

export function Node({ mode, number, status, summary, children, done }: {
  mode: Mode; number: number; status: string; summary: string; children?: ReactNode; done?: boolean;
}) {
  const [label, staff] = steps[number - 1];
  const current = mode.active === number;
  const expanded = !!children && !mode.collapsed.includes(number) && (mode.all || current);
  return <section className={c.row} data-active={current} data-off={!children} data-done={done}>
    <i aria-hidden>{number}</i>
    <div className={c.node}>
      <button className={c.heading} aria-label={label} aria-expanded={expanded} disabled={!children}
        onClick={() => mode.select(number)}>
        <b>{label}</b><span>{expanded ? staff : summary}</span>
        {status && <small>{status}</small>}
        {!!children && (expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />)}
      </button>
      {expanded && <div className={c.fields}>{children}</div>}
    </div>
  </section>;
}

type HeaderProps = {
  topic: string; slot: Slot; all: boolean; showAll: (value: boolean) => void; back: () => void;
  details: ReactNode; progress: string;
};

export function CanvasHeader({ topic, slot, all, showAll, back, details, progress }: HeaderProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [card, setCard] = useState(false);
  function inspect(full: boolean) {
    setCard(full);
    dialog.current?.showModal();
  }
  return <header className={c.top}>
    <button className={c.back} aria-label="返回作品" onClick={back}><ChevronLeft size={19} /></button>
    <h2 title={topic}>{topic}</h2>
    {slot.direction && <small className={c.pill}>{slot.direction}</small>}
    <button onClick={() => inspect(false)}><Pin size={14} />依据和要求</button>
    <div className={c.switches} role="group" aria-label="画布展开方式">
      <button aria-pressed={!all} onClick={() => showAll(false)}>只展开当前</button>
      <button aria-pressed={all} onClick={() => showAll(true)}>全部展开</button>
    </div>
    <button onClick={() => inspect(true)}><Contact size={15} />作品卡</button>
    <dialog ref={dialog} className={c.dialog} aria-label={card ? '作品卡' : '依据和要求'}>
      <button aria-label="关闭" onClick={() => dialog.current?.close()}><X size={16} /></button>
      <h3>{card ? '作品卡' : '依据和要求'}</h3>
      <h4>{topic}</h4>
      <p>已采用的计划 · {displayDate(slot.plannedOn)} · {slot.platforms.map(p => PLATFORMS[p].name).join(' / ')}</p>
      {slot.direction && <p>内容方向 · {slot.direction}</p>}
      {card ? <><p>{progress}</p>{details}</> : <p>保存标题、简介和稿子后再预览。只做模拟发布，不会向平台发送内容。</p>}
    </dialog>
  </header>;
}

type DockProps = {
  active: number; topic: string; platform: string; account: string; script: boolean;
  draft: { title: string; description: string; text: string }; modified: boolean; simulated: boolean;
  locked: boolean; disabled: boolean; choose: (title: string) => void;
};

export function WorkDock({ active, topic, platform, account, script, draft, modified, simulated, locked, disabled, choose }: DockProps) {
  const [preview, setPreview] = useState(false);
  const [name, staff] = steps[active - 1];
  return <aside className={c.dock} aria-label="创作助手">
    <div className={c.tabs} role="tablist" aria-label="作品工具" onKeyDown={event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      event.currentTarget.querySelector<HTMLButtonElement>('[aria-selected=false]')?.focus();
      setPreview(!preview);
    }}>
      <button role="tab" tabIndex={preview ? -1 : 0} aria-selected={!preview} onClick={() => setPreview(false)}><MessageCircle size={15} />对话</button>
      <button role="tab" tabIndex={preview ? 0 : -1} aria-selected={preview} onClick={() => setPreview(true)}><Eye size={15} />成品预览</button>
    </div>
    {preview ? <div role="tabpanel" aria-label="成品预览" className={c.content}>
      <div className={c.previewHead}><b>{platform}</b><small>{modified ? '含未保存修改' : '已存内容'} · 示意</small></div>
      <article className={c.preview}>
        {!script && <b>{account}</b>}
        <div className={c.cover}>{script ? <Play size={28} /> : <Image size={28} />}
          {script ? '未附成片' : '未附封面'}</div>
        <h3>{draft.title || '还没有标题'}</h3>
        {script && <b>{account}</b>}
        <p>{draft.description || '还没有简介'}</p>
        <small>{script ? '口播稿' : '正文'}{simulated && ' · 模拟脚本'}</small>
        <p>{draft.text || '还没有稿子'}</p>
      </article>
      <small>跟随当前编辑实时更新，模拟发布只使用已保存的版本。</small>
    </div> : <>
      <div className={c.person}><i><Sparkles size={14} /></i><b>{staff}</b> · {name}</div>
      <div role="tabpanel" aria-label="对话" className={c.content}>
        {locked ? <p>当前仅可查看作品。切到成品预览，核对已存内容。</p> : active === 2 ? <>
          <p className={c.message}>围绕「{topic}」的 10 个标题。选一条带到包装里，换成自己的说法再保存。</p>
          <small>本地模板 · 10 个标题</small>
          <ol className={c.ideas}>{titleIdeas(topic).map((title, i) =>
            <li key={title}><small>{i + 1}</small><span>{title}</span>
              <button disabled={disabled || title === draft.title} onClick={() => choose(title)}>
                {title === draft.title ? '已选' : '用这条'}</button></li>)}</ol>
        </> : <p className={c.message}>{
          active === 1 ? '这是从计划里定下的选题。点「包装」查看 10 个标题。'
            : active === 3 ? '先把开头写清楚，再用一个具体例子展开。可以切到成品预览，看看标题和稿子是否吻合。'
              : active === 6 ? '请在发布排期里核对已保存的版本。本次只做模拟。'
                : '模拟发布后可查看练习建议，再选下一条要修改的地方。'
        }</p>}
      </div>
      <label className={c.composer}>真实模型已暂停，暂不能发送对话。
        <textarea rows={1} disabled aria-label="对话输入" placeholder="对话暂不可用" /></label>
    </>}
  </aside>;
}
