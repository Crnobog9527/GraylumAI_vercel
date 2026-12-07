/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { withScheme } from '../../shared/profileLinks';
import { CAPTURE_VALUE_LIMIT, readCaptureOutput } from '../../shared/conversationCapture';
import type { AnsweredCard } from '../opc/answerCard';
import { parseProfileLink } from '../research/tools/accountLinks';
import { FIXED_QUESTIONS } from './fixedQuestions';

/*
 * Owner 2026-12-07: what the user answers on the benchmark card is always written to the checklist field
 * "对标账号（名称和主页地址，或没有）". The organizer (a model) usually writes it, but "find them for me" reads as a request and
 * links can be summarised away, so the host adds the user's own answer when the organizer's output misses it. The patch goes
 * through turn_close like any other (protected or confirmed values become suggestions).
 *
 * Only answers that are certainly benchmark accounts: the "none" option, what was sent from the card's box (it starts with
 * the card's prefix), or a message that is nothing but links. A sentence typed in the message box ("I have none, this is my
 * own page …") is the organizer's to read.
 */
const QUESTION = FIXED_QUESTIONS.find(q => q.id === 'benchmarks')!;
const FIELD = QUESTION.fieldId;
const PREFIXES = Object.values(QUESTION.input!.prefix);
const INPUT_KINDS = ['answer', 'acknowledgement', 'uncertainty', 'request', 'revision_request'];
/** Links as typed, query included: the data tools' parser cuts at "?", which some other sites need to name the account. */
const TYPED_LINK = /https?:\/\/(?:(?![,;])[\x21-\x7e])+/gi;
type Patch = { stepId?: unknown; fieldId?: unknown; value?: unknown };

/** A recognised profile link without its tracking query (the account is in the path); any other link as typed. */
const short = (link: string) => parseProfileLink(link) ? link.replace(/[?#].*$/, '') : link;
/** One link's identity: the account of a profile link, else the link without sentence punctuation or a closing slash. */
function linkKey(link: string): string {
  const bare = link.replace(/[.:!?)\]"'>]+$/, '');
  const found = parseProfileLink(bare);
  return found ? found.platform + ':' + found.account : bare.replace(/\/+$/, '');
}

/** The user's words when they fit the field, else as many whole links as fit and how many are only in the conversation. */
function linkValue(words: string, links: readonly string[]): string {
  const compact = words.replace(TYPED_LINK, short);
  if (Array.from(compact).length <= CAPTURE_VALUE_LIMIT) return compact;
  const room = CAPTURE_VALUE_LIMIT - 30, kept: string[] = [];
  for (const link of links.map(short)) if ([...kept, link].join('\n').length <= room) kept.push(link);
  if (!kept.length) return '';
  const rest = links.length - kept.length;
  return kept.join('\n') + (rest ? `\n（另有 ${rest} 个链接见对话）` : '');
}

/** The organizer's output, with the benchmark card's answer in it. Unchanged for any other turn. */
export function withBenchmarkAnswer(output: unknown, input: { answered: AnsweredCard | undefined; words: string; stepId: string }): unknown {
  const { answered, stepId } = input;
  if (!answered || !Object.values(QUESTION.question).includes(answered.card.question.trim())) return output;
  const words = withScheme(input.words.trim());
  // Every link, also one the data tools cannot read (a channel handle, a share link): the user still gave it.
  const links: string[] = words.match(TYPED_LINK) ?? [];
  const none = answered.optionIndex !== undefined && answered.optionIndex !== QUESTION.input!.option;
  const onlyLinks = links.length > 0 && !/\p{L}/u.test(words.replace(TYPED_LINK, ''));
  if (!none && !(links.length && (onlyLinks || PREFIXES.some(prefix => words.startsWith(prefix))))) return output;
  const given = (output && typeof output === 'object' ? output : {}) as { inputKind?: unknown; patches?: unknown; notes?: unknown;
    withdrawals?: unknown };
  const patches = Array.isArray(given.patches) ? given.patches as Patch[] : [];
  const mine = (patch: Patch) => patch?.stepId === stepId && patch.fieldId === FIELD;
  // Only a patch turn_close would write counts: it refuses a malformed output as a whole and discards a malformed patch.
  const written = readCaptureOutput(JSON.stringify(output), { [stepId]: { schema: [{ id: FIELD }] } })?.patches.find(mine)?.value;
  const kept = new Set((withScheme(written ?? '').match(TYPED_LINK) ?? []).map(linkKey));
  if (written !== undefined && links.every(link => kept.has(linkKey(link)))) return output;
  const value = none ? words : linkValue(words, links);
  if (!value) return output;
  return { inputKind: INPUT_KINDS.includes(given.inputKind as string) ? given.inputKind : 'answer',
    notes: Array.isArray(given.notes) ? given.notes : [],
    ...(Array.isArray(given.withdrawals) ? { withdrawals: given.withdrawals.slice(0, 12) } : {}),
    patches: [{ stepId, fieldId: FIELD, value, status: 'provisional', nature: 'fact', basis: 'user_statement' },
      ...patches.filter(patch => !mine(patch))].slice(0, 12) };
}
