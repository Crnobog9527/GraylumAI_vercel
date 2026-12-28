/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useRef, useState } from 'react';
import type { CanvasData } from '@repo/api/src/shared/growth';
import { PLATFORMS } from '../platforms';
import { command, exclusion, fields, formats, labels, modes, syncRows, forms, type Execute, type Field, type Form } from './platform-data';
import s from './platform.module.css';
import w from './writing.module.css';

type Actions = { data: CanvasData; execute: Execute };
export function Sync({ data, execute }: Actions) {
  const [selected, setSelected] = useState<Record<string, Field[]>>({});
  const [review, setReview] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  function reviewSelection(next: boolean) {
    setReview(next);
    requestAnimationFrame(() => heading.current?.focus());
  }
  const { shared } = data;
  if (!shared || !(shared.bodyId || shared.copyId)) return <p>先保存共用稿，再逐项核对差异。</p>;
  const rows = syncRows(data, selected);
  return <div className={s.list}>
    <h3 ref={heading} tabIndex={-1}>{review ? '核对同步范围' : '从共用稿同步'}</h3>
    <p>勾选要采用的字段，未勾选的保留平台原值。独有手改和已锁版本不会被覆盖。</p>
    {data.details.map((d, i) => {
      const target = data.view.targets[i];
      const name = PLATFORMS[target.platform].name;
      const checked = selected[d.targetId];
      const excluded = fields.every(f => exclusion(data, i, f));
      const unavailable = target.reason || target.state === 'position' || target.state === 'unavailable' || d.final;
      const skip = unavailable || (!d.content && !!exclusion(data, i, 'body')) || (excluded && !d.content?.outdated.length);
      const row = rows.find(v => v.targetId === d.targetId);
      if (review && !row) return <p key={name}>{name} · 不变</p>;
      return <div key={name} className={s.block}>
        {review ? <b>{name} · 追加第 {(target.version ?? 0) + 1} 版</b> :
          <label className={s.check}><input type="checkbox" checked={!!checked} disabled={!!skip} onChange={e => {
            const next = { ...selected };
            if (e.target.checked) next[d.targetId] = fields.filter(f => !exclusion(data, i, f));
            else delete next[d.targetId];
            setSelected(next);
          }}/>{name} · {formats[target.form]}</label>}
        {skip && <small>{exclusion(data, i, 'body') || '暂无可同步内容'}</small>}
        {checked && fields.map(f => {
          const reason = exclusion(data, i, f);
          const apply = checked.includes(f);
          const same = d.content?.[f] === shared[f];
          return <div key={f} className={s.field}>
            {review ? <b>{labels[f]} · {apply ? '采用共用稿' : '保留平台稿'}{same && ' · 内容相同'}</b> :
              <label className={s.check}><input type="checkbox" disabled={!!reason} checked={apply}
                onChange={e => setSelected({ ...selected, [d.targetId]: e.target.checked ? [...checked, f] : checked.filter(k => k !== f) })}/>
                {name} {labels[f]}{reason && ' · ' + reason}</label>}
            <p>原稿　{d.content?.[f] || '空'}</p>
            {!reason && !same && <p>共用　{shared[f] || '空'}</p>}
          </div>;
        })}
        {checked && !d.content && !checked.includes('body') && <p>首版需要正文，本次将排除该平台。</p>}
      </div>;
    })}
    {review ? <div className={s.buttons}>
      <button onClick={() => reviewSelection(false)}>返回调整</button>
      <button className={w.next} onClick={() => execute({ ...command(data), op: 'sync', bodyId: shared.bodyId, copyId: shared.copyId,
        targets: rows }, '已按选择追加新版，未选平台保持不变。')}>确认同步 {rows.length} 个平台</button>
    </div> : <button className={w.next} disabled={!rows.length} onClick={() => reviewSelection(true)}>核对同步范围</button>}
  </div>;
}

export function Promote({ data, index, execute }: Actions & { index: number }) {
  const [picked, pick] = useState<Field[]>([]);
  const d = data.details[index];
  const offer = d.offer;
  const shared = data.shared;
  if (!d.content || !offer || !shared) return null;
  return <details className={s.block}><summary>用这版作共用稿</summary>
    <p>只带入你选中的内容，沿用品牌定位。不带入平台定位、素材、确认或回执。</p>
    {fields.map(f => {
      const unavailable = !offer.eligible.includes(f);
      const needsRoot = f === 'body' && shared.needsRoot;
      return <div className={s.field} key={f}>
        <label className={s.check}><input type="checkbox" disabled={unavailable || needsRoot}
          checked={picked.includes(f)} onChange={e => pick(e.target.checked ? [...picked, f] : picked.filter(k => k !== f))}/>
          {labels[f]}{unavailable ? ' · 形式或来源不适合共享' : needsRoot ? ' · 请先按品牌定位生成共用脚本' : ''}</label>
        {!unavailable && <><p>共用　{shared[f] || '空'}</p><p>平台　{d.content?.[f] || '空'}</p></>}
      </div>;
    })}
    <button disabled={!picked.length} onClick={() => execute({ ...command(data), op: 'promote', targetId: d.targetId,
      fields: picked, previewHash: offer.previewHash }, '共用稿已另存。各平台版本不变。')}>确认另存为共用稿</button>
  </details>;
}

function Choice({ data, execute, choice }: Actions & { choice: CanvasData['choices'][number] }) {
  const { platform, targetRevision, bindingId, goalId, allowed } = choice;
  const [form, setForm] = useState<Form>(choice.form ?? forms[platform][0]);
  const name = PLATFORMS[platform].name;
  return <div className={s.block}>
    <b>{name} · {modes[choice.mode]}</b>
    <p>{choice.form ? '恢复原稿和形式，定位差异需另行核对。' : goalId ? '沿用已确认的平台目标。' : '计划外新增，不更改原计划。'}</p>
    {!allowed ? <p>请核对品牌、平台目标或现有发布锁。</p> : <div className={s.buttons}>
      <select disabled={!!choice.form} value={form} aria-label={name + ' 形式'} onChange={e => setForm(e.target.value as Form)}>
        {forms[platform].map(f => <option key={f} value={f}>{formats[f]}</option>)}
      </select>
      <button onClick={() => execute({ ...command(data), op: 'target', active: true, form, platform, targetRevision, bindingId, goalId },
        '已加入' + name + '，原稿和原计划保持不变。')}>{choice.form ? '确认加回' : '确认添加'} {name}</button>
    </div>}
  </div>;
}

export function Platforms({ data, execute, index }: Actions & { index: number }) {
  const t = data.view.targets[index];
  const d = data.details[index];
  return <div className={s.list}>
    <h3>调整平台</h3>
    {data.choices.map(choice => <Choice key={choice.platform} {...{ data, execute, choice }}/>)}
    {!data.choices.length && <small>暂无其他已确认定位的平台可添加。</small>}
    {t && !t.reason && <details className={s.block}>
      <summary>撤下 {PLATFORMS[t.platform].name}</summary>
      <p>只从本次准备清单撤下。保留平台稿和历史，不会取消任何发布任务。</p>
      {d.withdraw && <p>这会同时撤回该平台已采纳的试验，重新加回不会恢复试验。</p>}
      <button onClick={() => execute({ ...command(data), op: 'target', platform: t.platform, form: t.form,
        targetRevision: d.targetRevision, bindingId: d.bindingId, active: false, goalId: d.goalId,
        ...d.withdraw && { withdraw: d.withdraw } }, '已撤下平台，历史仍保留。')}>{d.withdraw ? '确认撤下并撤回试验' : '确认撤下'}</button>
    </details>}
  </div>;
}
