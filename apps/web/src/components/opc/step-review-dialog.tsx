/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
"use client";
import { useEffect, useRef, useState } from "react";
import { checklistTitle } from "./field-change";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ChatInlineNotice } from "@/components/chat/ChatInlineNotice";
import styles from "./capture-checklist.module.css";
import { EMPTY_VALUE, type ChecklistField, type ReviewProblem, type VisibleStep } from "./capture-state";
import { PageSkeleton } from '@/components/ui/page-skeleton';

export type StepReviewProps = {
  stepNo?: number;
  title: string;
  schema: readonly ChecklistField[];
  /** Exactly what this confirmation compares and writes: the review baseline plus the user's edits. */
  reviewed: VisibleStep;
  /** Text of each update the user saw when the review opened. */
  updates: Record<string, string>;
  deferred: ReadonlySet<string>;
  problems: readonly ReviewProblem[];
  /** The content changed after the review opened; the user has to look again. */
  changed: boolean;
  loading?: boolean;
  loadError?: boolean;
  busy: boolean;
  onEdit: (fieldId: string, value: string) => void;
  onDefer: (fieldId: string, deferred: boolean) => void;
  onConfirm: () => void;
  onClose: () => void;
  /** Confirming keeps the user on this step (an account revision, or the last step): the button must not promise the next one. */
  stays?: boolean;
  /** The page's error line; shown here once the user has pressed confirm, since the page behind the dialog is out of sight. */
  error?: string;
};

const problemText: Record<ReviewProblem["reason"], string> = {
  required: "这是必需信息：请补充；暂时无法确定时，勾选暂缓并写明原因。",
  reason_required: "请写下暂缓的原因。",
  non_answer: "「好的」「不知道」这类回应本身不是这一项的内容，请写下实际内容或暂缓。",
};

/**
 * The whole-step review ("核对并确认"): every field is editable through the normal
 * autosave, a required field can be deferred with a written reason, and pending
 * updates are shown so the user knows they are not part of this confirmation.
 */
export function StepReviewDialog(props: StepReviewProps) {
  const dialog = useRef<HTMLElement>(null);
  const blocked = props.busy || props.loading || props.loadError;
  const [tried, setTried] = useState(false);
  useEffect(() => { dialog.current?.focus(); }, []);
  // A confirmation that did not go through says why where the user looks: the first item to fix, or the notice that the
  // content changed, comes into view (POSITIONING-FIX: the dialog seemed to ignore the click and stay open).
  const stopped = props.problems.length > 0 || props.changed || Boolean(tried && props.error);
  useEffect(() => {
    if (stopped) dialog.current?.querySelector<HTMLElement>('[role="alert"]')?.scrollIntoView({ block: "center" });
  }, [stopped, props.problems, props.changed, props.error]);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4"
      onMouseDown={event => { if (event.target === event.currentTarget && !props.busy) props.onClose(); }}>
      <section ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label={`核对并确认：${props.title}`}
        className={styles.dialog} onKeyDown={event => { if (event.key === "Escape" && !props.busy) props.onClose(); }}>
        <header><h2>{props.stepNo && !props.stays ? `核对第 ${props.stepNo} 步，然后进入第 ${props.stepNo + 1} 步` : "核对并确认：" + props.title}</h2>
          <button type="button" aria-label="关闭核对" disabled={props.busy} onClick={props.onClose}>×</button></header>
        <p>这一步的信息越丰富、越准确，最后的评估结果就越好。请逐项再看一遍，想一想每一项是否准确、有没有要补充或修改的，
          确认无误后再{props.stays ? "确认这一步" : "进入下一步"}。</p>
        <p>确认的是下面你看到的这一版内容。还没处理的“根据对话整理的更新”不会被确认，确认后仍可采用。</p>
        {props.loading && <PageSkeleton compact rows={2} label="已保存的内容读取中"/>}
        {props.loadError && <ChatInlineNotice tone="warning" alert>
          读取未完成，暂时不能确认。请关闭核对页后重试，你的输入仍保留。
        </ChatInlineNotice>}
        {props.changed && <ChatInlineNotice tone="warning" alert>
          内容刚刚有变化（整理结果、另一个窗口的修改、前面步骤的修改或新的更新），已刷新为最新内容。请重新核对后再确认。
        </ChatInlineNotice>}
        {props.schema.map(field => {
          const value = props.reviewed.values[field.id] ?? EMPTY_VALUE;
          const deferred = props.deferred.has(field.id);
          const problem = props.problems.find(item => item.fieldId === field.id);
          const update = props.updates[field.id];
          return (
            <div key={field.id} className={styles.reviewField}>
              <label htmlFor={`review-${field.id}`}>{checklistTitle(field.title)}{field.required ? "（必需）" : "（选填）"}</label>
              <Textarea id={`review-${field.id}`} aria-label={`核对：${checklistTitle(field.title)}`} maxLength={400} disabled={Boolean(blocked)}
                placeholder={deferred ? "写下暂时无法确定的原因" : field.required ? "请补充这一项" : "选填，可以留空"}
                value={value.value} onChange={event => props.onEdit(field.id, event.target.value)}/>
              <label className={styles.defer}>
                <input type="checkbox" checked={deferred} disabled={Boolean(blocked)}
                  onChange={event => props.onDefer(field.id, event.target.checked)}/>
                暂时无法确定，写明原因后暂缓（确认正式定位前需要补上）
              </label>
              {update && <p className={styles.note}>有一条根据对话整理的更新尚未处理：{update}</p>}
              {problem && <p className={styles.problem} role="alert">{problemText[problem.reason]}</p>}
            </div>
          );
        })}
        {props.problems.length > 0 && <p className={styles.problem}>还有 {props.problems.length} 项需要处理，已在对应输入框下方标出。</p>}
        {tried && props.error && <ChatInlineNotice tone="warning" alert>{props.error}</ChatInlineNotice>}
        <footer>
          <p>确认后还可以回来改，改了要重新确认。</p>
          <Button variant="outline" disabled={props.busy} onClick={props.onClose}>返回继续补充</Button>
          <Button disabled={Boolean(blocked)} onClick={() => { setTried(true); props.onConfirm(); }}>
            {props.stays ? "确认这一步" : "确认无误，进入下一步"}</Button>
        </footer>
      </section>
    </div>
  );
}
