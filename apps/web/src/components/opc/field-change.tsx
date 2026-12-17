/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { memo, useEffect, useRef, useState, type ReactElement } from "react";
import { Pencil } from "lucide-react";
export type RenderAccount = (value: string) => React.ReactNode;
import styles from "./field-change.module.css";

const titles: Record<string, string> = {
  "变现可行性判断": "能不能赚到钱", "平台建议": "在哪个平台做", "对标结论": "跟谁学",
};
export function checklistTitle(title: string) {
  return Object.hasOwn(titles, title) ? titles[title] : title;
}

export const FieldPreview = memo(function FieldPreview({ id, title, value, renderAccount, disabled, children }: {
  id: string; title: string; value: string; renderAccount?: RenderAccount; disabled: boolean; children: ReactElement;
}) {
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node || open) return;
    const observer = new ResizeObserver(() => setLong(node.scrollHeight > node.clientHeight + 1));
    observer.observe(node);
    return () => observer.disconnect();
  }, [value, editing, open, disabled]);
  return <div className={styles.entry}>
    {editing && !disabled ? children : <p className={open ? undefined : styles.clamp} ref={ref}>{(renderAccount?.(value) ?? value) || "还没聊到"}</p>}
    {(!editing || disabled) && (long || open) &&
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "收起" : "看全文"}</button>}
    {!disabled && (editing ? <button type="button" onClick={() => setEditing(false)}>完成编辑</button> :
      <button id={id} type="button" aria-label={"修改" + title} onClick={() => {
        setEditing(true);
        requestAnimationFrame(() => document.getElementById(id)?.focus({ preventScroll: true }));
      }}><Pencil size={14} aria-hidden /></button>)}
  </div>;
});

// The editor is limited to 400 characters. Bound the comparison for older or unusually long entries too.
function words(value: string) {
  return Array.from(new Intl.Segmenter("zh", { granularity: "word" }).segment(value), part => part.segment);
}
type Run = { kind: "same" | "add" | "remove"; text: string };
export function compareWords(before: string, after: string) {
  if (Math.max(before.length, after.length) > 400 || typeof Intl.Segmenter !== "function") return null;
  const a = words(before), b = words(after);
  const lengths = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lengths[i][j] = a[i] === b[j] ? 1 + lengths[i + 1][j + 1] : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  if (a.length && b.length && lengths[0][0] * 3 < Math.max(a.length, b.length)) return null;
  const runs: Run[] = [];
  function append(kind: Run["kind"], text: string) {
    const last = runs.at(-1);
    if (last?.kind === kind) last.text += text;
    else runs.push({ kind, text });
  }
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (a[i] === b[j]) { append("same", a[i++]); j++; }
    else if (i < a.length && (j === b.length || lengths[i + 1][j] >= lengths[i][j + 1])) append("remove", a[i++]);
    else append("add", b[j++]);
  }
  return runs;
}

const entries = (value: string) => value.split(/[\n、；;，]+/).map(s => s.trim()).filter(Boolean);

export function FieldChange({ before, after, accounts, renderAccount }: { before: string; after: string; accounts: boolean; renderAccount?: RenderAccount }) {
  if (accounts) {
    const remaining = entries(before);
    const added: string[] = [];
    let same = 0;
    for (const item of entries(after)) {
      const at = remaining.indexOf(item);
      if (at === -1) added.push(item);
      else { same++; remaining.splice(at, 1); }
    }
    return <div className={styles.change}>
      {added.map((item, i) => <p key={i}><ins>新增　{renderAccount?.(item) ?? item}</ins></p>)}
      {remaining.map((item, i) => <p key={i}>去掉　<del>{renderAccount?.(item) ?? item}</del></p>)}
      {same > 0 && <p>另有 {same} 个没变</p>}
    </div>;
  }
  const runs = compareWords(before, after);
  return <div className={styles.change}>{runs ? runs.map(({ kind, text }, i) =>
    kind === "same" ? text : kind === "add" ? <ins key={i}><small>新增</small>{text}</ins>
      : <span key={i}><small>去掉</small><del>{text}</del></span>)
    : <><p>新版</p><p>{after}</p><details><summary>看原来的</summary>{before}</details></>}</div>;
}
