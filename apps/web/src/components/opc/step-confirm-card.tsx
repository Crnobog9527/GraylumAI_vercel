/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CircleCheck } from "lucide-react";
import { checklistTitle } from "./field-change";
import { Button } from "@/components/ui/button";
import styles from "./capture-checklist.module.css";
import { editedLocally, fieldMeta, fieldState, hasContent, needsLook, shownValue, stepProgress, type FieldValue, type StepInformation } from "./capture-state";

export type ConfirmCardRow = { id: string; title: string; text: string; look: boolean; state: ReturnType<typeof fieldState> };
/** The server's per-step confirmation signal (opc.read `stepConfirmation`, #713). Display only, never a permission. */
export type StepSignal = { requiredComplete: boolean; stepConfirmed: boolean; stepReady: boolean; needsLookFieldIds: string[] };
/** "stale": the cached values are newer than this signal (a save was applied locally; the next read refreshes it). */
export function readStepSignal(raw: unknown): StepSignal | "stale" | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  if (value.stale === true) return "stale";
  if (typeof value.requiredComplete !== "boolean" || typeof value.stepConfirmed !== "boolean" || typeof value.stepReady !== "boolean" ||
      !Array.isArray(value.needsLookFieldIds) || !value.needsLookFieldIds.every(id => typeof id === "string")) return undefined;
  return { requiredComplete: value.requiredComplete, stepConfirmed: value.stepConfirmed, stepReady: value.stepReady,
    needsLookFieldIds: value.needsLookFieldIds as string[] };
}

export type ConfirmCardModel = {
  ready: boolean;
  /** The shown readiness and marks are current: no local edit is newer than the server's signal. */
  current: boolean;
  rows: ConfirmCardRow[];
  /** Fields to glance at: content the AI organized or suggested, not yet confirmed. */
  look: string[];
  missing: { id: string; title: string }[];
  /** Pending "根据对话整理的更新" in this step; they are not part of a confirmation. */
  updates: number;
};


/**
 * What the step's confirmation card shows, every filled value in full. The server's signal (#713) decides readiness and
 * the fields to look at; while a local edit is newer than that signal, or for a server without it, the same rules are
 * derived locally and the card is not `current`. A field the user has edited locally reads as theirs.
 */
export function confirmCardModel(info: StepInformation | undefined, edits?: Record<string, FieldValue>,
  signal?: StepSignal | "stale"): ConfirmCardModel {
  const progress = stepProgress(info, edits);
  const edited = (info?.schema ?? []).some(field => editedLocally(info, edits, field.id));
  const server = signal && signal !== "stale" && !edited ? signal : undefined;
  const rows = (info?.schema ?? []).filter(field => hasContent(shownValue(info, edits, field.id))).map(field => {
    const value = shownValue(info, edits, field.id);
    // A stale signal's provenance may be stale too: no marks until the next read.
    const look = server ? server.needsLookFieldIds.includes(field.id) : signal !== "stale" &&
      !editedLocally(info, edits, field.id) && needsLook(value, field, fieldMeta(info, field.id));
    // The whole value: one click confirms exactly what the card shows, never an unseen remainder.
    return { id: field.id, title: field.title, text: value.value.trim(), look, state: fieldState(value) };
  });
  return { ready: server ? server.stepReady : progress.ready, current: Boolean(server) || (!signal && !edited),
    rows, look: rows.filter(row => row.look).map(row => row.id),
    missing: progress.missingRequired.map(field => ({ id: field.id, title: field.title })), updates: progress.updates };
}

export type StepConfirmCardProps = {
  stepId: string;
  title: string;
  info: StepInformation | undefined;
  /** The step's unsaved local edits. */
  edits?: Record<string, FieldValue>;
  /** opc.read `stepConfirmation[stepId]`, unparsed. */
  signal?: unknown;
  /** A step confirmation already started; the button continues it. */
  resuming: boolean;
  disabled: boolean;
  /** Confirming stays on this step (an account revision, or the last step): the button must not promise the next step. */
  stays?: boolean;
  /** The step may be confirmed now: upstream steps confirmed, no reply running. */
  canConfirm: boolean;
  /**
   * One click: confirm exactly what is shown (snapshot and upstream checks still apply). `settled` is false when the
   * content changed, or the tab became visible, moments before the click: the page then opens the review instead.
   */
  onConfirm: (settled: boolean) => void;
  /** Highlight the fields to change in the right checklist. */
  onEdit: (fieldIds: string[]) => void;
  /** The full review: edit everything, or defer a required item with a written reason. Locked like the confirmation. */
  onReview: () => void;
  /**
   * The complete card is folded to one line until the user opens it (Owner 11-27 run: the full card left the conversation a
   * strip). Folded, it offers no confirmation: one click confirms only what the user has opened and seen. Default folded.
   */
  startOpen?: boolean;
  /**
   * The user tried to move on from this step (for example "这一步先到这里"). Only then does a step with missing required items say
   * what is missing; while the user is still chatting nothing is shown (Owner 2026-12-07). Entering the next step stays gated on the
   * server either way.
   */
  movingOn?: boolean;
  /**
   * POSITIONING-FIX (Owner 2026-12-07): with this, a step whose information is complete no longer lists it above the message box
   * (a narrow copy of the right checklist); the card only points to the checklist, where each item is read and the step confirmed.
   */
  stepNo?: number;
  nextTitle?: string;
  onShowChecklist?: () => void;
};

/**
 * How long the card's content must have been on screen, unchanged and in a visible tab, before one click may
 * confirm it. Data can refresh without the user doing anything (for example a sign-in event re-reading every
 * query when the tab becomes visible again), so a click right after a change is a click on content the user
 * has not had time to see; it opens the review instead.
 */
export const CARD_SETTLE_MS = 2000;
export function shownLongEnough(at: { changedAt: number; visibleAt: number; now: number }) {
  return at.now - Math.max(at.changedAt, at.visibleAt) >= CARD_SETTLE_MS;
}

/** When the shown content last changed, and when the tab last became visible. */
function useShownSince(content: string) {
  const since = useRef({ changedAt: 0, visibleAt: 0 });
  // A layout effect runs before the browser paints the new rows, so no click can land on them with the old time.
  useLayoutEffect(() => { since.current.changedAt = Date.now(); }, [content]);
  useEffect(() => {
    since.current.visibleAt = Date.now();
    const onVisible = () => { if (document.visibilityState === "visible") since.current.visibleAt = Date.now(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);
  return () => shownLongEnough({ ...since.current, now: Date.now() });
}

// The dialog keeps the complete original. The conversation shows just its first sentence.
export function summarySentence(title: string, text: string) {
  for (const label of [title, checklistTitle(title)]) {
    if (!text.startsWith(label)) continue;
    const rest = text.slice(label.length).trimStart();
    if (/^[:：]/.test(rest) && rest.slice(1).trim()) text = rest.slice(1).trim();
  }
  return text.match(/^[^。！？!?\n]+[。！？!?]?/u)?.[0] || text;
}

export function reviewLabel(stays: boolean, stepNo?: number) {
  return stays ? "核对并确认这一步" : stepNo ? `核对并进入第 ${stepNo + 1} 步` : "核对并进入下一步";
}

/** The one confirmation card of a step, pinned above the message box until the step is confirmed. */
export function StepConfirmCard({ stepId, title, info, edits, signal, resuming, disabled, stays, canConfirm, onConfirm, onEdit, onReview,
  startOpen = false, movingOn = false, stepNo, nextTitle, onShowChecklist }: StepConfirmCardProps) {
  const model = confirmCardModel(info, edits, readStepSignal(signal));
  const [open, setOpen] = useState<{ stepId: string; open: boolean }>({ stepId, open: startOpen });
  // Another step starts folded again.
  const opened = open.stepId === stepId ? open.open : startOpen;
  // The step is part of what is shown: switching steps restarts the wait even when the rows look the same. Opening the card
  // shows the rows for the first time, so it restarts the wait too.
  const settled = useShownSince(JSON.stringify([stepId, title, model.rows, model.updates, opened]));
  // Never confirm from a stale signal: wait for the edit to save and the read to refresh.
  const confirmNow = canConfirm && (resuming || model.current);
  // Nothing recorded yet: the conversation has just started, no card.
  if (!model.ready && !model.rows.length && !resuming) return null;
  if (!model.ready && !resuming && !movingOn) return null;
  if (!model.ready && !resuming) return (
    <section className={`${styles.confirmCard} ${styles.confirmMissing}`} aria-label="本步确认">
      <p>“{title}”还差：{model.missing.map(field => field.title).join("、")}。可以继续和 AI 教练聊，或在右侧直接填写。</p>
      <div>
        <Button variant="outline" disabled={disabled} onClick={() => onEdit(model.missing.map(field => field.id))}>去右侧补充</Button>
        <button type="button" className={styles.linkButton} disabled={disabled || !canConfirm} onClick={onReview}>暂时无法确定，写原因暂缓</button>
      </div>
    </section>
  );
  if (!resuming && onShowChecklist) {
    if (!model.current || model.updates || !canConfirm || disabled || model.missing.length) return null;
    const next = stepNo ? `第 ${stepNo + 1} 步` : "下一步";
    return (
      <section className={styles.confirmCard} aria-label="本步确认" data-checklist-guide="">
        <strong><CircleCheck size={19} aria-hidden/>{stepNo ? `第 ${stepNo} 步` : title}聊完了，{stays ? "可以核对了" : "可以进入" + next}</strong>
        <dl className={styles.summaryRows}>{model.rows.map(row => <div key={row.id}>
          <dt>{checklistTitle(row.title)}</dt><dd>{summarySentence(row.title, row.text)}</dd>
        </div>)}</dl>
        <div><Button onClick={onReview}>{reviewLabel(!!stays, stepNo)}</Button>
          <Button variant="outline" onClick={onShowChecklist}>查看清单</Button></div>
        <p>{!stays && nextTitle && (stepNo === 2 && /定位|执行/.test(nextTitle)
          ? "第 3 步会定下你的账号名称、简介和第一个月怎么发。" : next + "会一起确定“" + nextTitle + "”。")}确认后还可以回来改。</p>
      </section>
    );
  }
  if (!resuming && !opened) return (
    <section className={`${styles.confirmCard} ${styles.confirmFolded}`} aria-label="本步确认" data-folded="">
      <p title={`“${title}”的信息齐了，共 ${model.rows.length} 项`}>“{title}”的信息齐了，共 {model.rows.length} 项{model.look.length
        ? `，${model.look.length} 项请看一眼` : ""}</p>
      <div>
        <Button disabled={disabled} aria-expanded={false} onClick={() => setOpen({ stepId, open: true })}>展开核对</Button>
      </div>
    </section>
  );
  return (
    <section className={styles.confirmCard} aria-label="本步确认">
      <p>{resuming ? `“${title}”的确认还没完成，点一下继续。` : `“${title}”的信息齐了，请看一眼再确认：`}</p>
      <ul>{model.rows.map(row => <li key={row.id} data-look={row.look || undefined}><span>{row.title}</span>
        {row.state === "deferred" ? "（暂缓）" : ""}{row.text}</li>)}</ul>
      {model.look.length > 0 && <p>标出“请看一眼”的是根据对话整理或 AI 教练建议的内容，你自己填写的不用再看。</p>}
      {!model.current && !resuming && <p>刚改过的内容正在保存和刷新，完成后就可以确认。</p>}
      {model.updates > 0 && <p>还有 {model.updates} 条“根据对话整理的更新”没处理，它们不会被确认，确认后仍可采用。</p>}
      <div>
        <Button disabled={disabled || !confirmNow} onClick={() => onConfirm(resuming || settled())}>
          {resuming ? "继续完成确认" : stays ? "没问题，确认这一步" : "没问题，进入下一步"}</Button>
        {!resuming && <Button variant="outline" disabled={disabled}
          onClick={() => onEdit(model.look.length ? model.look : model.rows.map(row => row.id))}>我要改</Button>}
        {/* Resuming runs the retained confirmation: fields stay locked and the review would resume it too. */}
        {!resuming && <button type="button" className={styles.linkButton} disabled={disabled || !canConfirm} onClick={onReview}>逐项核对或暂缓</button>}
        {!resuming && !startOpen && <button type="button" className={styles.linkButton} aria-expanded
          onClick={() => setOpen({ stepId, open: false })}>收起</button>}
      </div>
    </section>
  );
}

/** Bring the first field to change into view in the right checklist and put the cursor in it. */
export function focusChecklistField(stepId: string, fieldId: string | undefined) {
  if (!fieldId || typeof document === "undefined") return;
  requestAnimationFrame(() => {
    const field = document.getElementById(`${stepId}-${fieldId}`);
    field?.scrollIntoView({ block: "center", behavior: "smooth" });
    field?.focus({ preventScroll: true });
  });
}
