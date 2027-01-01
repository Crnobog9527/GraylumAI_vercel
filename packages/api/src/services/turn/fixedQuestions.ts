/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { GROWTH_PLATFORMS, type GrowthPlatform } from '../../shared/growth/platforms';
import { platformComingSoon } from '../../shared/platformAvailability';
import { questionToolCardSchema, readAgentTurnBody, type QuestionCard } from '../../shared/agentTurn';
import type { ReplyLocale } from '../../shared/replyLocales';
import { linksIn } from '../research/tools/accountLinks';
import { withScheme } from '../../shared/profileLinks';
import type { HostTurnContext } from './agent/hostTurn';
import type { HistoryItem } from './db';

/*
 * Owner 2026-11-27 option C (MASTER_PLAN §2.1, "固定问题由系统出卡"): a fixed list of neutral questions, each with its short options.
 * The host, not the model, decides when one is asked and shows its card, so a list question always gets its card:
 *  - only a field that has a fixed question gets one; personal fields (experience, strengths, stories, customers, what the user
 *    already has) stay prose, as everything outside the list does. Benchmark accounts have one (Owner 2026-12-07): "I have some"
 *    opens a box on the card for the profile links, or "I have none, find them for me";
 *  - only when the next empty field of the step is that field, so the coach's own order of questions is kept, or when the coach
 *    asks a later list field's question word for word (laterFixedQuestions);
 *  - never on the conversation's first opening, a step summary, or once the step is ready or confirmed;
 *  - only in the interview (mode mentor): importing an existing positioning (mode manual) asks for the user's material instead;
 *  - not when the user asks in this turn for no questions or options (that request overrides the question rules, agentTurnPrompt.ts;
 *    review of #2060);
 *  - never twice in a round, and not when the user answered the field in the same turn (the organizer wrote it);
 *  - never about the field whose card the user is answering in this turn: the next question waits for the organizer's write.
 * Cards carry no recommendation; the page adds the "Other" entry. The questions and options are copy (the decision allows edits).
 */
type Localized = Record<ReplyLocale, string>;
export type FixedQuestion = { id: string; fieldId: string; question: Localized; options: Record<ReplyLocale, readonly string[]>;
  /** The option that opens a box for typing on the card, and the line saying how to fill it. */
  input?: { option: number; hint: Localized; prefix: Localized };
  /** One line under each option: what it means and when to choose it. */
  descriptions?: Record<ReplyLocale, readonly string[]>;
  /** Asked only while the step's benchmark search has not started (no keyword or candidate card, no qualified account). */
  beforeResearch?: true };

export const FIXED_QUESTIONS: readonly FixedQuestion[] = [
  { id: 'goal', fieldId: 'goal',
    question: { 'zh-Hans': '你做这个账号，最希望它最后带来什么？', 'zh-Hant': '你做這個帳號，最希望它最後帶來什麼？',
      en: 'What do you most want this account to bring you in the end?' },
    options: { 'zh-Hans': ['每月多份零花钱', '给生意带客户', '慢慢做成主业', '卖课程或产品', '先试试适不适合'],
      'zh-Hant': ['每月多份零用錢', '幫生意帶客人', '慢慢做成主業', '賣課程或產品', '先試試適不適合'],
      en: ['Some side income', 'Customers for my business', 'A full-time living', 'Selling courses or products', 'Just trying it out'] } },
  { id: 'platform', fieldId: 'platforms',
    question: { 'zh-Hans': '你打算先在哪个平台做？', 'zh-Hant': '你打算先在哪個平台做？', en: 'Which platform do you want to start on?' },
    ...(platformComingSoon('xiaohongshu') ? { descriptions: {
      'zh-Hans': ['暂不支持查对标，可先用抖音查', '可查对标', '按实际运营计划选择', '按实际运营计划选择'],
      'zh-Hant': ['暫不支援查對標，可先用抖音查', '可查對標', '按實際營運計畫選擇', '按實際營運計畫選擇'],
      en: ['Choose for your content', 'Choose for your content', 'Choose for your content', 'Benchmark search unavailable'],
    } } : {}),
    options: { 'zh-Hans': ['小红书', '抖音', '视频号', 'B站'], 'zh-Hant': ['小紅書', '抖音', 'YouTube', 'Instagram'],
      en: ['TikTok', 'YouTube', 'Instagram', 'Xiaohongshu'] } },
  { id: 'benchmarks', fieldId: 'benchmarks',
    question: { 'zh-Hans': '你有没有觉得“我想做成这样”的账号？', 'zh-Hant': '你有沒有覺得「我想做成這樣」的帳號？',
      en: 'Is there an account you would like yours to be like?' },
    options: { 'zh-Hans': ['我有对标账号', '我没有对标账号，你帮我找'], 'zh-Hant': ['我有對標帳號', '我沒有對標帳號，你幫我找'],
      en: ['I have some', 'I have none, find them for me'] },
    input: { option: 0, hint: { 'zh-Hans': '粘贴主页链接，多个链接一行一个。要完整的主页地址，分享短链认不出来。',
      'zh-Hant': '貼上主頁連結，多個連結一行一個。要完整的主頁網址，分享短連結認不出來。',
      en: 'Paste profile links, one per line. Use the full profile address; short share links are not recognised.' },
      prefix: { 'zh-Hans': '我的对标账号：', 'zh-Hant': '我的對標帳號：', en: 'My benchmark accounts:' } } },
  { id: 'weekly_time', fieldId: 'resources',
    question: { 'zh-Hans': '你每周大概能拿出多少时间做账号？', 'zh-Hant': '你每週大概能拿出多少時間做帳號？',
      en: 'How much time can you give the account each week?' },
    options: { 'zh-Hans': ['3 小时以内', '3 到 6 小时', '6 到 10 小时', '10 小时以上'],
      'zh-Hant': ['3 小時以內', '3 到 6 小時', '6 到 10 小時', '10 小時以上'],
      en: ['Under 3 hours', '3 to 6 hours', '6 to 10 hours', 'Over 10 hours'] } },
  { id: 'filming', fieldId: 'resources',
    question: { 'zh-Hans': '拍内容时，你能接受哪种方式？', 'zh-Hant': '拍內容時，你能接受哪種方式？', en: 'How are you willing to make content?' },
    options: { 'zh-Hans': ['真人出镜', '不露脸只拍画面', '图文为主', '配音讲解'], 'zh-Hant': ['真人出鏡', '不露臉只拍畫面', '圖文為主', '配音講解'],
      en: ['On camera', 'Hands and scenes only', 'Mostly images and text', 'Voice-over'] } },
  { id: 'budget', fieldId: 'resources',
    question: { 'zh-Hans': '起步阶段，你打算花多少钱？', 'zh-Hant': '起步階段，你打算花多少錢？', en: 'How much do you plan to spend at the start?' },
    options: { 'zh-Hans': ['基本不花钱', '几百元以内', '一两千元', '更多'], 'zh-Hant': ['基本不花錢', '幾百元以內', '一兩千元', '更多'],
      en: ['Almost nothing', 'Under $100', '$100 to $500', 'More'] } },
  { id: 'benchmark_kind', fieldId: 'benchmark_findings', beforeResearch: true,
    question: { 'zh-Hans': '你想先参考哪一类账号？', 'zh-Hant': '你想先參考哪一類帳號？', en: 'Which kind of account do you want to learn from first?' },
    options: { 'zh-Hans': ['本地同行', '外地同类博主', '相邻品类'], 'zh-Hant': ['本地同行', '外地同類創作者', '相鄰品類'],
      en: ['Local peers', 'Similar creators elsewhere', 'Neighbouring niches'] },
    descriptions: {
      'zh-Hans': ['和你同城、同一行业的账号。靠到店或本地客户赚钱时选它。', '别的地方做同样内容的账号。生意不限本地、想直接借鉴选题和拍法时选它。',
        '看你内容的是同一批人，但做的是别的题材。同类账号很少或想做出差别时选它。'],
      'zh-Hant': ['和你同城、同一行業的帳號。靠到店或本地客人賺錢時選它。', '別的地方做同樣內容的帳號。生意不限本地、想直接借鏡選題和拍法時選它。',
        '看你內容的是同一批人，但做的是別的題材。同類帳號很少或想做出差別時選它。'],
      en: ['Same city, same trade. Choose it when your customers are local.',
        'The same content made elsewhere. Choose it to borrow topics and formats when you are not tied to one place.',
        'Same audience, a different subject. Choose it when few accounts do what you do, or to stand apart.'] } },
];

/** Fixed host text that comes with the question (per-turn data in the current message, never in the cached instructions). */
export const FIXED_QUESTION_NOTE = 'Host question of this turn. Unless the user\'s message already answers it, end your reply with exactly '
  + 'this question as your one main question. The host shows its options on a card under your reply: never list options, examples '
  + 'or categories for it in prose, and do not call ask_question. A short acknowledgement and why you ask are fine. A brief or '
  + 'broad answer still answers it: then never ask this question again, not even to narrow it down.';

/** The user asks for no questions or options in this turn ("先不要提问或给选项，只回答我的问题"). */
// Simplified and Traditional forms both (a zh-Hant user writes Traditional characters).
const NO_QUESTIONS = new RegExp(['(不要|别|別|不用|先别|先別|暂时不要|暫時不要|先不要)(再)?(问我|問我|问|問|提问|提問|追问|追問|(给|給)我?(选项|選項)|出(选项|選項)|列(选项|選項))',
  '只(回答|说|說)(我的)?(这个|這個)?(问题|問題)', '直接(回答|(说|說)(结论|結論))',
  '\\bno (more )?(questions|options)\\b', "\\bdon'?t ask\\b", '\\bwithout (any )?(questions|options)\\b', '\\bjust answer\\b'].join('|'), 'i');

export type ChosenQuestion = { fixed: FixedQuestion; question: string; options: readonly string[]; descriptions?: readonly string[];
  input?: { option: number; hint: string; prefix: string } };

/** The question texts of the cards saved in this round (any step), from the saved replies (mentorReplyBody). */
function askedInRound(history: readonly HistoryItem[], roundId: string): Set<string> {
  const asked = new Set<string>();
  for (const item of history) {
    if (item.role !== 'assistant') continue;
    let saved: { roundId?: unknown };
    try { saved = JSON.parse(item.content) as typeof saved; } catch { continue; }
    const card = saved?.roundId === roundId ? readAgentTurnBody(item.content).card : null;
    if (card) asked.add(card.question.trim());
  }
  return asked;
}

/*
 * The field of the fixed card under the coach's latest reply: the user's message of this turn answers it (an option, "Other",
 * or words). Read from the saved card's question text, exactly as the host wrote it; any other card or no card gives null.
 */
function answeredField(history: readonly HistoryItem[]): string | null {
  const last = [...history].reverse().find(item => item.role === 'assistant');
  const question = last ? readAgentTurnBody(last.content).card?.question.trim() : undefined;
  if (!question) return null;
  return FIXED_QUESTIONS.find(q => Object.values(q.question).includes(question))?.fieldId ?? null;
}

/** The user's own benchmark links are on the list: they are judged directly, no kind of account is asked (Owner 2026-12-07). */
const ownBenchmarks = (host: HostTurnContext) => host.checklist.some(step => step.fields.some(field =>
  field.id === 'benchmarks' && linksIn(withScheme(field.value ?? '')).length > 0));

const labels: Record<GrowthPlatform, string> = { instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube', x: 'X' };
export const coachPlatforms = GROWTH_PLATFORMS.map(id => labels[id]);

type Pick = { workspace?: boolean; host: HostTurnContext; history: readonly HistoryItem[]; roundId: string; locale: ReplyLocale;
  firstOpening: boolean; summary: boolean; mode: unknown; words: string };

/** The step's empty list fields in order, the next field the user is asked about, and the question of each list field. */
function plan(input: Pick): { next: string | null; questions: Map<string, ChosenQuestion> } | null {
  const { host } = input;
  if (input.mode !== 'mentor' || input.summary || input.firstOpening || NO_QUESTIONS.test(input.words)
    || host.confirmation?.stepReady || host.confirmation?.stepConfirmed) return null;
  const fields = host.checklist.find(step => step.id === host.stepId)?.fields ?? [];
  // The field the user is answering in this turn is not asked about again in it (pay4 2026-11-27, seq 13-14): the organizer
  // writes this turn's answer only after the coach's reply, so before it the field still reads empty.
  const answering = input.words.trim() ? answeredField(input.history) : null;
  const missing = fields.filter(field => field.required && field.status === 'missing' && field.id !== answering);
  // The next field the user is asked about: the first empty one the user supplies; in a step of the coach's drafts only (step 2),
  // the first empty one with a fixed question.
  const next = missing.find(field => field.role === 'user_fact')
    ?? missing.find(field => FIXED_QUESTIONS.some(fixed => fixed.fieldId === field.id));
  const research = host.research;
  const researchStarted = Boolean(research && (research.cards.length > 0 || research.benchmarks.qualified > 0));
  const asked = askedInRound(input.history, input.roundId);
  const questions = new Map<string, ChosenQuestion>();
  for (const field of missing) {
    const fixed = FIXED_QUESTIONS.find(q => q.fieldId === field.id && !(q.beforeResearch && (researchStarted || ownBenchmarks(host)))
      && !Object.values(q.question).some(text => asked.has(text)));
    if (input.workspace && fixed?.id === 'benchmarks') continue; // Both legacy choices initiate research.
    if (input.workspace && fixed?.id === 'platform') {
      questions.set(field.id, { fixed, question: fixed.question[input.locale], options: coachPlatforms });
    } else if (fixed) questions.set(field.id, { fixed, question: fixed.question[input.locale], options: fixed.options[input.locale],
      ...(fixed.descriptions ? { descriptions: fixed.descriptions[input.locale] } : {}),
      ...(fixed.input ? { input: { option: fixed.input.option, hint: fixed.input.hint[input.locale],
        prefix: fixed.input.prefix[input.locale] } } : {}) });
  }
  return { next: next?.id ?? null, questions };
}

/** The fixed question this turn asks, or null (see the rules above). */
export function fixedQuestionFor(input: Pick): ChosenQuestion | null {
  const found = plan(input);
  return found?.next ? found.questions.get(found.next) ?? null : null;
}

/*
 * The list questions of the step's later empty fields (pay2 2026-11-27, seq 10). The host picks before the organizer writes this
 * turn's answer: when the user answers the field the host expected next (or answers it in passing), the coach goes on to the
 * field after it, which the host did not know. The coach therefore gets each later list field's question to ask word for word
 * when its question is about that field, and the host shows that card when the reply contains the question exactly.
 */
export function laterFixedQuestions(input: Pick): ChosenQuestion[] {
  const found = plan(input);
  return found ? [...found.questions].filter(([fieldId]) => fieldId !== found.next).map(([, chosen]) => chosen) : [];
}

/** Fixed host text that comes with the later questions (per-turn data in the current message). */
export const LATER_QUESTIONS_NOTE = 'Questions of later fields of this step. When your one main question is about one of these fields '
  + '(for example because the user\'s message answers the field you asked about), ask exactly its question as written here and end '
  + 'your reply with it. The host shows its options on a card: never list options, examples or categories for it in prose, and do '
  + 'not call ask_question.';

// Exact containment after removing Markdown emphasis and spaces only ("**你打算先在哪个平台做？**"): no fuzzy matching.
const plain = (text: string) => text.replace(/[*_\s]/g, '');

/**
 * The card the host shows under the reply, or null: of the host's question and the later ones, the one whose exact question the
 * reply ends with last; without one, the host's question of this turn. Never a question whose field the organizer wrote this
 * turn (the user answered it).
 */
export function fixedCardChoice(input: { chosen: ChosenQuestion | null; later: readonly ChosenQuestion[]; reply: string;
  written: (fieldId: string) => boolean }): ChosenQuestion | null {
  const reply = plain(input.reply);
  const open = [...(input.chosen ? [input.chosen] : []), ...input.later].filter(q => !input.written(q.fixed.fieldId));
  const quoted = open.map(q => ({ q, at: reply.lastIndexOf(plain(q.question)) })).filter(x => x.at >= 0).sort((a, b) => b.at - a.at);
  if (quoted[0]) return quoted[0].q;
  return input.chosen && !input.written(input.chosen.fixed.fieldId) ? input.chosen : null;
}

/** Whether the organizer wrote the question's field this turn (the user answered it in passing: no card). */
export function organizerWrote(output: unknown, stepId: string, fieldId: string): boolean {
  const patches = output && typeof output === 'object' ? (output as { patches?: unknown }).patches : undefined;
  return Array.isArray(patches) && patches.some(patch => Boolean(patch) && typeof patch === 'object'
    && (patch as { stepId?: unknown }).stepId === stepId && (patch as { fieldId?: unknown }).fieldId === fieldId);
}

/** The card the host shows under the coach's words: no recommendation; the coach's words are its message. */
export function fixedQuestionCard(chosen: ChosenQuestion, message: string): QuestionCard {
  return questionToolCardSchema.parse({ question: chosen.question, options: [...chosen.options], recommended: null, message,
    recommendationReason: null, ...(chosen.input ? { input: chosen.input } : {}),
    ...(chosen.descriptions ? { descriptions: [...chosen.descriptions] } : {}) });
}

/** Fixed host text when the keyword card is held back (Owner 2026-11-28, J); never model-written. */
export const KEYWORDS_BEFORE_STEP = '关键词卡在对标那一步、用户选好想参考哪一类账号之后才出。现在不要出关键词卡，也不要说已经发了；'
  + '告诉用户到对标那一步会先问想参考哪一类账号，再请用户确认搜索关键词。';
export const KEYWORDS_BEFORE_KIND = '先问用户想参考哪一类账号（宿主会在你的回复下出选项卡），用户选好后再出关键词卡。现在不要出关键词卡，'
  + '也不要说已经发了。';

/*
 * Owner 2026-11-28 (J, pay4 seq 20/22): the keyword card came at the end of step 1, before step 2 asked which kind of account the user
 * wants to learn from. The host holds the card back until that question was shown: on a step before the benchmark step until the
 * findings are confirmed (all steps confirmed and too few benchmarks: the page reopens on step 1 and offers 继续找对标), and on
 * the benchmark step only once the kind card was shown in this round, the search has started, the findings are written, or the step
 * does not ask it (an import, mode manual). Returns the host text for the coach while it is held, else null.
 */
export function keywordCardHeld(input: { host: HostTurnContext; history: readonly HistoryItem[]; roundId: string; mode: unknown }): string | null {
  const { host } = input;
  const benchmarkStep = host.checklist.findIndex(step => step.fields.some(field => field.id === 'benchmark_findings'));
  const current = host.checklist.findIndex(step => step.id === host.stepId);
  if (benchmarkStep < 0 || current < 0 || current > benchmarkStep) return null;
  const findings = host.checklist[benchmarkStep]!.fields.find(field => field.id === 'benchmark_findings');
  if (current < benchmarkStep) return findings?.status === 'confirmed' ? null : KEYWORDS_BEFORE_STEP;
  const kind = FIXED_QUESTIONS.find(q => q.id === 'benchmark_kind')!;
  const research = host.research;
  const started = Boolean(research && (research.cards.length > 0 || research.benchmarks.qualified > 0));
  const shown = Object.values(kind.question).some(text => askedInRound(input.history, input.roundId).has(text));
  return input.mode !== 'mentor' || started || findings?.status !== 'missing' || shown || ownBenchmarks(host)
    ? null : KEYWORDS_BEFORE_KIND;
}

/** The saved option, never a model's alternative. Later corrections follow normal capture protection.
 * Keep malformed output invalid so the close can report the failed organizer. */
export function coachNotes(output: unknown, stepId: string,
  answer?: { card: QuestionCard; optionIndex?: number }, upstream: string[] = []) {
  const allowed = new Set([stepId, ...upstream]);
  if (!output || typeof output !== 'object' || !('patches' in output) || !Array.isArray(output.patches)) return output;
  const platform = FIXED_QUESTIONS.find(q => q.id === 'platform')!;
  const selection = answer && answer.optionIndex !== undefined && Object.values(platform.question).includes(answer.card.question)
    ? answer.card.options[answer.optionIndex] : undefined;
  const patches = output.patches.filter(p => allowed.has(p?.stepId) && (p.stepId !== stepId || p.fieldId !== 'platforms' || !selection));
  if (selection && coachPlatforms.includes(selection)) {
    patches.push({ stepId, fieldId: 'platforms', value: selection, status: 'provisional', nature: 'decision', basis: 'user_statement' });
  }
  const withdrawals = 'withdrawals' in output && Array.isArray(output.withdrawals)
    ? { withdrawals: output.withdrawals.filter(w => allowed.has(w?.stepId) && (w.stepId !== stepId || !selection || w.fieldId !== 'platforms')) } : {};
  return { ...output, patches, ...withdrawals };
}

/** An answer cannot cross rounds or replace a value the user filled since the card was shown. */
export function checkCoachCard(history: readonly HistoryItem[], roundId: string, card: QuestionCard,
  values?: Record<string, { value?: unknown }>) {
  const last = [...history].reverse().find(m => m.role === 'assistant');
  const fixed = FIXED_QUESTIONS.find(q => Object.values(q.question).includes(card.question));
  if (!last || JSON.parse(last.content)?.roundId !== roundId || !fixed || fixed.id === 'benchmarks'
    || (fixed.id === 'platform' && JSON.stringify(card.options) !== JSON.stringify(coachPlatforms))
    || values?.[fixed.fieldId]?.value)
    throw new Error('TURN_ANSWER_SOURCE_DENIED');
}
