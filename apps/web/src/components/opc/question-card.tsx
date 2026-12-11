/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useEffect, useId, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { QuestionCard } from "@repo/api/src/shared/agentTurn";
import { withScheme } from "@repo/api/src/shared/profileLinks";
import styles from "./question-card.module.css";

/** Label of the fixed last entry; the message box placeholder uses the same wording. */
export const OTHER_LABEL = "其他";
export const OTHER_PLACEHOLDER = "其他：自己补充";

/**
 * One open mentor question with suggested answers, docked above the message box
 * like an attachment preview (`docked`). A clicked option is sent as the next
 * turn's plain user input; the option the mentor recommends carries a small
 * "推荐" tag and the mentor's reason directly under it. The fixed "其他" entry
 * sends nothing: it moves focus to the message box, where the user answers in
 * their own words. The card never locks that box.
 *
 * A card with `input` has one option that sends nothing either: it opens a
 * box on the card (profile links, one per line) with the line saying how to
 * fill it; what the user types there is sent as a free answer. Addresses
 * typed without "https://" get it added; the box never turns an answer away.
 * A card with `descriptions` shows one line under each option.
 *
 * On the positioning page the open card is a message in the conversation (POSITIONING-LAYOUT, Owner 2026-12-08); once
 * answered it becomes `AnsweredQuestion` on the user's side. `docked` (attached above the message box) is kept for the
 * landing demo.
 */
export function QuestionCardView({
  card,
  disabled = false,
  onAnswer,
  onOther,
  docked = false,
  reveal = false,
  onDismiss,
}: {
  card: QuestionCard;
  /** Temporarily not sendable, for example while another reply is running. */
  disabled?: boolean;
  /** No option index: the text was typed in the card's own box. */
  onAnswer?: (input: string, optionIndex?: number) => void;
  /** Called by the fixed "其他" entry; the page focuses its message box. */
  onOther?: () => void;
  /** Shown attached above the message box. */
  docked?: boolean;
  /**
   * Scrolls a newly docked card into view when the page scrolls as a whole on a screen too short for the conversation, the card
   * and the box together (360x640), so every option is seen without looking for it (defect E, Owner 2026-11-27). Only the
   * conversation page; a demo on a public page never moves the page.
   */
  reveal?: boolean;
  /** Folds a docked card away; a one-line placeholder in the conversation shows it again. */
  onDismiss?: () => void;
}) {
  const reasonId = useId();
  const reasonIndex = card.recommendationReason ? card.recommended : null;
  const ref = useRef<HTMLElement>(null);
  const [boxOpen, setBoxOpen] = useState(false);
  // Once per card: the page parses the card again on every render (typing included), so the effect keys on what the card says,
  // not on the object; a card shown again after being folded mounts anew and is revealed once more (review of #2061).
  const identity = card.question + "\n" + card.options.join("\n");
  useEffect(() => { if (docked && reveal) ref.current?.scrollIntoView?.({ block: "nearest" }); }, [docked, reveal, identity]);
  return (
    <section ref={ref} aria-label="AI 教练提问" data-question-card="open" className={cn(styles.card, docked && styles.docked)}>
      <p className={styles.head}>AI 教练提问</p>
      <p className={styles.question}>{card.question}</p>
      <div role="group" aria-label="建议选项" className={cn(styles.options, card.descriptions && styles.described)}>
        {card.options.map((option, index) => (
          <div key={option} className={styles.optionItem}>
            <button type="button" className={styles.option} disabled={disabled}
              aria-describedby={index === reasonIndex ? reasonId : undefined}
              aria-expanded={index === card.input?.option ? boxOpen : undefined}
              onClick={() => index === card.input?.option ? setBoxOpen(open => !open) : onAnswer?.(option, index)}>
              {option}
              {index === card.recommended && <span className={styles.tag}>推荐</span>}
              {card.descriptions && <span className={styles.detail}>{card.descriptions[index]}</span>}
            </button>
            {index === reasonIndex && <p id={reasonId} className={styles.reason}>{card.recommendationReason}</p>}
          </div>
        ))}
        <button type="button" className={cn(styles.option, styles.other)} disabled={disabled} onClick={() => onOther?.()}>
          {OTHER_LABEL}
        </button>
      </div>
      {card.input && boxOpen && <LinkBox hint={card.input.hint} disabled={disabled}
        onSend={text => onAnswer?.(linkAnswer(card.input!.prefix, text))}/>}
      {/* Last in reading order so the options come first; drawn top-right. */}
      {docked && onDismiss && (
        <button type="button" className={styles.dismiss} aria-label="收起提问" onClick={onDismiss}><X size={15}/></button>
      )}
    </section>
  );
}

/** What the box sends: the card's prefix, then the typed text with "https://" added to bare addresses and a space before a link
 * stuck to a number or label ("1.https://"). */
export const linkAnswer = (prefix: string, text: string) =>
  prefix + "\n" + withScheme(text.trim()).replace(/([.):：,;])(?=https?:\/\/)/gi, "$1 ");

/** The card's own box for profile links. Whatever the user typed is sent: the coach asks about what it cannot read. */
export function LinkBox({ hint, disabled, onSend }: { hint: string; disabled?: boolean; onSend: (text: string) => void }) {
  const hintId = useId(), [text, setText] = useState("");
  return (
    <div className={styles.box}>
      <p id={hintId} className={styles.hint}>{hint}</p>
      <textarea aria-label="对标账号主页链接" aria-describedby={hintId} className={styles.input} rows={3} maxLength={2000}
        autoFocus placeholder="例如 youtube.com/@名字" value={text} onChange={event => setText(event.target.value)}/>
      <button type="button" className={styles.send} disabled={disabled || !text.trim()} onClick={() => onSend(text)}>发送链接</button>
    </div>
  );
}

/** One-line placeholder in the conversation while an unanswered docked card is folded away. */
export function OpenQuestionRecord({ card, onShow }: { card: QuestionCard; onShow?: () => void }) {
  return (
    <section aria-label="AI 教练提问记录" data-question-card="folded" className={styles.folded}>
      <span className={styles.foldedText}><span className={styles.head}>AI 教练提问 · 待回答</span>{card.question}</span>
      <button type="button" className={styles.show} onClick={onShow}>显示选项</button>
    </section>
  );
}

/**
 * An answered question, on the user's side of the conversation (POSITIONING-LAYOUT v5, Owner 2026-12-08): the question in small
 * faint text (at most two lines; a tap shows the rest), then "✓ the answer", with the 推荐 tag when it is the recommended option.
 * The options not chosen are not shown, so a later review still sees what was asked and what was answered.
 */
export function AnsweredQuestion({ card, answer }: { card: QuestionCard; answer: string }) {
  const [open, setOpen] = useState(false);
  const recommended = typeof card.recommended === "number" && card.options[card.recommended] === answer.trim();
  return (
    <section aria-label="已回答的提问" data-message-role="user" data-question-card="answered" className={styles.answered}>
      <button type="button" className={styles.answeredQuestion} data-open={open || undefined} aria-expanded={open}
        title={open ? undefined : card.question} onClick={() => setOpen(value => !value)}>{card.question}</button>
      <p className={styles.answeredChoice}><Check size={14} aria-label="已选" className={styles.check}/>
        <span>{answer}</span>{recommended && <span className={styles.tag}>推荐</span>}</p>
    </section>
  );
}
