/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { confirmCardModel, readStepSignal, reviewLabel, type StepConfirmCardProps } from "./step-confirm-card";
import { checklistTitle } from "./field-change";
import styles from "./capture-checklist.module.css";

export const CONTINUE_QUESTION = "请接着问我这一步还缺的信息。";

type Props = Pick<StepConfirmCardProps, "info" | "edits" | "signal" | "disabled" | "stays" | "onReview"> &
  { stepNo: number; canAsk: boolean; onAsk: () => void };

export function ChecklistAction({ info, edits, signal, disabled, stays, stepNo, canAsk, onAsk, onReview }: Props) {
  const model = confirmCardModel(info, edits, readStepSignal(signal));
  const incomplete = model.missing.length > 0;
  const note = model.updates ? `先看完上面 ${model.updates} 处更新，选择采用或忽略，再确认这一步。`
    : incomplete ? `还差 ${model.missing.length} 项：${model.missing.map(f => checklistTitle(f.title)).join("、")}。`
    : !model.ready || !model.current ? "正在核对最新内容…" : `第 ${stepNo} 步的内容齐了，请核对一遍。`;
  return <div className={styles.guideFooter} role="status">
    <p>{note}</p>
    {incomplete && !model.updates ? canAsk && <button type="button" disabled={disabled}
      onClick={onAsk}>让教练接着问我</button> : <button type="button"
      disabled={disabled || !model.ready || !model.current || model.updates > 0} onClick={onReview}>{reviewLabel(!!stays, stepNo)}</button>}
  </div>;
}
