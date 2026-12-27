/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import { useState } from 'react';
import { usePositionEdits } from './edits';
import s from './position.module.css';

type Field = { id: string; title: string };

// Only match a label the user supplied. Never guess a field from unstructured prose.
export function pastedFields(text: string, fields: Field[]) {
  const rows = text.split(/\r?\n/).map(line => /^\s*([^:：]+?)\s*[:：]\s*(.+)$/.exec(line));
  return fields.flatMap(field => {
    const matches = rows.filter(row => row?.[1] === field.title);
    const value = matches[0]?.[2]?.trim();
    return matches.length === 1 && value && value.length <= 400 ? [{ field, value }] : [];
  });
}

export function Existing({ memoryKey, open, fields, importStep, active }: {
  memoryKey: string; open: boolean; fields: Field[];
  importStep: (items: ReturnType<typeof pastedFields>) => void;
  active?: { field: Field; value: string; update: (value: string) => void };
}) {
  const { originals, remember } = usePositionEdits();
  const text = originals.get(memoryKey) ?? '';
  const [visible, show] = useState(open || !!text);
  if (!visible) return <button type="button" className={s.modify} onClick={() => show(true)}>我已有定位</button>;
  const items = pastedFields(text, fields);
  return <section className={s.existing}>
    <h3>核对已有定位</h3>
    <p>贴入已有内容，每行写一项，例如「目标：积累第一批观众」。按左边的栏目名核对，每次只填一步的空白项。没有栏目名的内容可以逐项粘贴。</p>
    <textarea aria-label="已有定位内容" rows={4} value={text} onChange={e => remember(memoryKey, e.target.value)}
      placeholder={fields.map(field => field.title + '：').join('\n')} />
    {text && <p role="status">{items.length ? '本步可填入' + items.map(item => '「' + item.field.title + '」').join('、')
      : '未匹配到本步空白项。可直接在左边补充，每项最多 400 字。'}</p>}
    <div className={s.actions}>
      {items.length > 0 && <button type="button" className={s.primary} onClick={() => importStep(items)}>填入这一步</button>}
      {active && !active.value.trim() && !items.length && text.trim() && text.trim().length <= 400 &&
        <button type="button" className={s.primary} onClick={() => active.update(text.trim())}>填入「{active.field.title}」</button>}
      <button type="button" className={s.modify} onClick={() => show(false)}>收起原文</button>
      {text && <button type="button" className={s.modify} onClick={() => remember(memoryKey, '')}>清空粘贴区</button>}
    </div>
    <small>原文仅在本次工作区内保留。填入后请逐步保存并确认。</small>
  </section>;
}
