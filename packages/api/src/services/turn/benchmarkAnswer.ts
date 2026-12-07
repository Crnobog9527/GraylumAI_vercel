/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { CAPTURE_VALUE_LIMIT } from '../../shared/conversationCapture';
import type { AnsweredCard } from '../opc/answerCard';
import { linksIn } from '../research/tools/accountLinks';
import { FIXED_QUESTIONS } from './fixedQuestions';

/*
 * Owner 2026-12-07: what the user answers on the benchmark card is always written to the checklist field
 * "对标账号（名称和主页地址，或没有）". The organizer (a model) usually writes it, but "find them for me" reads as a request and
 * links can be summarised away, so the host adds the user's own words when the organizer's output misses them. The patch goes
 * through turn_close like any other (protected or confirmed values become suggestions).
 */
const QUESTION = FIXED_QUESTIONS.find(q => q.id === 'benchmarks')!;
const FIELD = QUESTION.fieldId;
type Patch = { stepId?: unknown; fieldId?: unknown; value?: unknown };

/** The user's words when they fit the field, else as many of the links in them as fit. */
function linkValue(words: string, links: readonly string[]): string {
  if (Array.from(words).length <= CAPTURE_VALUE_LIMIT) return words;
  let value = '';
  for (const link of links) {
    const next = value ? value + '\n' + link : link;
    if (next.length > CAPTURE_VALUE_LIMIT) break;
    value = next;
  }
  return value;
}

/** The organizer's output, with the benchmark card's answer in it. Unchanged for any other turn. */
export function withBenchmarkAnswer(output: unknown, input: { answered: AnsweredCard | undefined; words: string; stepId: string }): unknown {
  const { answered, stepId } = input;
  if (!answered || !Object.values(QUESTION.question).includes(answered.card.question.trim())) return output;
  const words = input.words.trim();
  // Every link, also one the data tools cannot read (a channel handle, a share link): the user still gave it.
  const links = linksIn(words);
  const none = answered.optionIndex !== undefined && answered.optionIndex !== QUESTION.input!.option;
  // A free answer without a link (a name, a question of their own) is the organizer's to read.
  if (!none && !links.length) return output;
  const base = output && typeof output === 'object' && Array.isArray((output as { patches?: unknown }).patches)
    ? output as { patches: Patch[] } : { inputKind: 'answer', patches: [] as Patch[], notes: [] };
  const mine = (patch: Patch) => patch?.stepId === stepId && patch.fieldId === FIELD;
  const written = base.patches.find(mine)?.value;
  if (typeof written === 'string' && written.trim() && Array.from(written).length <= CAPTURE_VALUE_LIMIT) {
    if (links.every(link => written.includes(link))) return output;
  }
  const value = none ? words : linkValue(words, links);
  if (!value) return output;
  return { ...base, patches: [{ stepId, fieldId: FIELD, value, status: 'provisional', nature: 'fact', basis: 'user_statement' },
    ...base.patches.filter(patch => !mine(patch))].slice(0, 12) };
}
