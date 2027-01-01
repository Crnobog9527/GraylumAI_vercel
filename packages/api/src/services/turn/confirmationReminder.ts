/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { ReplyLocale } from '../../shared/replyLocales';

/*
 * Owner 2026-11-27 (pay2, two runs): with the step ready and the confirmation card already asked for, the coach kept asking
 * again (seq 12-18 of the first run; seq 20 and 22 of the second, after the host had told it so with confirmationAsked). The
 * card stays on screen, so the host itself drops a sentence that asks for it again, before the user sees it: the reply is
 * streamed sentence by sentence and what is shown is what is saved. Only on a turn the host marked confirmationAsked, and not
 * when the user asks to go on in words (the coach then points to the card once, agentTurnPrompt.ts).
 */
// A request names the card and asks for it: click it, go confirm, or that it is still in the chat. A sentence that only mentions
// the card ("确认卡里的课程规模也会更新") is kept (review of #2059).
const CARD = /确认卡|確認卡|卡片|confirmation card|the card/i;
// Simplified and Traditional forms both (review of #2062: a zh-Hant reply is written in Traditional characters).
const ASK = new RegExp(['点', '點', '按一下', 'click', 'tap', 'press', '(还|還|仍)在(聊天|对话|對話)', '在聊天(里|裡)',
  'still (in|on) (the )?(chat|screen)', '(请|請).{0,8}(确认|確認)', '去(确认|確認)', 'confirm (this|the) step'].join('|'), 'i');
// Since 2026-12-07 the step is confirmed in the checklist on the right: a request sends the user there to check or confirm.
// Saying what went into the checklist or what is not confirmed yet is not a request and is kept (review of #2109).
const CHECKLIST_ASK = new RegExp(['(请|請|麻烦|麻煩)[^。！？，,\\n]{0,10}(定位清单|定位清單)[^。！？，,\\n]{0,12}(核对|核對|确认|確認)',
  '(^|[，,：:；;]|的话|的話|你|您|可以|直接|记得|記得)\\s*(先)?(去|到)[^。！？，,\\n]{0,8}(定位清单|定位清單)[^。！？，,\\n]{0,12}(核对|核對|确认|確認)',
  '(定位清单|定位清單)[^。！？，,\\n]{0,8}(点|點)(一下)?[^。！？，,\\n]{0,4}(确认|確認)',
  '\\b(go to|open|check|review|click)\\b[^.!?]{0,40}\\bchecklist\\b[^.!?]{0,40}\\bconfirm\\b',
  '\\bconfirm\\b[^.!?]{0,40}\\bchecklist\\b'].join('|'), 'i');
const NOT_A_REQUEST = /尚未|还没|還沒|未确认|未確認|不用|不必|无需|無需|\b(not|no need|don'?t|won'?t|nothing)\b/i;
const ASSENT = /^\s*(继续|繼續|下一步|没问题|沒問題|好的?|可以|行|确认|確認|ok(ay)?|next|continue|go on)[\s。.!！~～了吧啊呀]*$/i;
const END = '。！？!?';
const CLOSER = '*”"’）)」』';

/** Whole sentences at the start of text (each with its end mark and closing marks, or one line break), and what is left. */
function sentences(text: string, final: boolean): { done: string[]; rest: string } {
  const done: string[] = [];
  let start = 0, i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '\n') { if (i > start) done.push(text.slice(start, i)); done.push('\n'); start = i + 1; i += 1; continue; }
    const english = c === '.' && /\s/.test(text[i + 1] ?? (final ? ' ' : ''));
    if (END.includes(c) || english) {
      let j = i + 1;
      while (j < text.length && (END.includes(text[j]!) || CLOSER.includes(text[j]!))) {
        // Bold marks close this sentence only when it opened bold; otherwise they open the next one.
        if (text[j] === '*' && (text.slice(start, j).split('**').length - 1) % 2 === 0) break;
        j += 1;
      }
      // A mark at the very end may still get its closing marks in the next delta.
      if (j === text.length && !final) break;
      done.push(text.slice(start, j)); start = j; i = j; continue;
    }
    i += 1;
  }
  return { done, rest: text.slice(start) };
}
/** A sentence that asks (again) for the step's confirmation: the checklist, or the card older replies named. */
export const asksForConfirmationCard = (sentence: string) => (CHECKLIST_ASK.test(sentence) && !NOT_A_REQUEST.test(sentence))
  || (CARD.test(sentence) && ASK.test(sentence));

/*
 * pay4 2026-11-27, seq 26: a discovery round that ran out of lookups goes on by itself (the page sends the next reply, Owner
 * 2026-10-23, 3 A: the user types nothing), yet the coach told the user to reply "继续" if it did not. On a turn whose search
 * goes on, the host drops a sentence that asks the user to reply "continue"; the page itself says so past its limit.
 */
const REPLY_CONTINUE = /(回|回复|回覆|說|说|发|發|打|输入|輸入|鍵入|键入)(我|一下|给我|給我)?(一句|一声|一聲|个|個)?\s*[“"「『‘']?(继续|繼續)|\b(reply|say|type|send)\b[^.!?。！？]{0,12}\bcontinue\b/i;
export const asksToReplyContinue = (sentence: string) => REPLY_CONTINUE.test(sentence);

/** What the reply says when it was nothing but that request (review of #2062): the search goes on, the user replies nothing. */
const automatic = /(?:自动|自動|下一[条條次]|我[会會]|正在|还在|還在).{0,20}(?:接着搜|接著搜|继续搜|繼續搜|再搜|接着找|接著找|扩大搜索|擴大搜尋)|(?:自动|自動)(?:继续|繼續)/;
const automaticEn = /\b(?:automatically|on (?:its|my) own|without (?:you|your)|(?:i|we)(?:'ll| will) (?:keep|continue|resume) (?:looking|searching))\b/i;
const searchPromise = /(?:搜|搜尋|搜索|查找)完.{0,8}(?:告诉|告訴|通知|回[覆复]|[给給]你.{0,4}(?:结果|結果))|(?:搜索|搜尋|查找)(?:还|還|也|仍然|仍)?(?:会继续|會繼續)/;
const noActionNeeded = /(?:不用|无需|不必|無需).{0,5}(?:回复|回覆|操作)/;
export const searchClaim = (sentence: string) => automatic.test(sentence) || searchPromise.test(sentence)
  || (noActionNeeded.test(sentence) && /(?:接着搜|接著搜|继续搜|繼續搜|再搜|正在搜|还在搜|還在搜|等我搜|搜完)/.test(sentence))
  || (automaticEn.test(sentence) && /\b(?:continu\w*|search\w*|looking|resume)\b/i.test(sentence));

export const SEARCH_PAUSED: Record<ReplyLocale, string> = {
  'zh-Hans': '还没搜完。点「继续搜索对标账号」会消耗积分。',
  'zh-Hant': '還沒搜尋完。點「繼續搜尋對標帳號」會消耗積分。',
  en: 'Search paused. Continuing the benchmark search costs credits.',
};
export const SEARCH_GOES_ON: Record<ReplyLocale, string> = { 'zh-Hans': '还在接着搜，搜完会直接告诉你。',
  'zh-Hant': '還在接著搜，搜完會直接告訴你。', en: "Still searching. I'll tell you as soon as it's done." };

/*
 * Owner 2026-11-28 (I, pay4 seq 28/30/32): three replies running asked the user to open the benchmark accounts and check them
 * themselves. The coach is given what the host fetched to judge by (benchmarkFetch.ts) and may ask once; after a saved reply of the
 * step asked, the host drops a sentence that asks again. A sentence asking for profile links is another request and is kept.
 */
const CHECK_ACCOUNTS = new RegExp(['(点开|點開|打开|打開|点进|點進|翻一下|翻翻|去看|看一眼|看看)[^。！？\\n]{0,16}(主页|主頁|账号|帳號|简介|簡介)',
  '(主页|主頁)[^。！？\\n]{0,10}(看一眼|看看|核实|核實)',
  '\\b(you (could|can|might)|please|could you)\\b[^.!?]{0,20}\\b(open|visit|check|look at)\\b[^.!?]{0,30}\\b(profiles?|accounts?)\\b'].join('|'), 'i');
const LINKS = /链接|鏈接|\blinks?\b/i;
// Review of #2063: only a request to the user counts. It speaks to the user; a sentence that says the user need not ("不用你点开…")
// or reports the coach's own look ("我打开账号主页看了，它做的是甜品") is the coach's judgment and is kept.
const TO_USER = /你|您|(请|請|麻烦|麻煩)|\b(you|please)\b/i;
const NEED_NOT = new RegExp(['(不用|不必|无需|無需|不需要|用不着|用不著|别|別)[^。！？\\n]{0,6}(点开|點開|打开|打開|点进|點進|去看|看|翻)',
  "\\b(no need|(do not|don'?t|needn'?t) (need to )?(open|visit|check|look))\\b"].join('|'), 'i');
/** What the reply says when it was nothing but that request again (review of #2063): what could not be checked stays unverified. */
export const UNVERIFIED_NOTED: Record<ReplyLocale, string> = { 'zh-Hans': '没能核实的账号，我会在结论里标成"未核实"。',
  'zh-Hant': '沒能核實的帳號，我會在結論裡標成「未核實」。', en: "I'll mark any account I could not verify as unverified." };

/** A sentence that asks the user to open the accounts and check them. */
export const asksUserToCheckAccounts = (sentence: string) => CHECK_ACCOUNTS.test(sentence) && !LINKS.test(sentence)
  && TO_USER.test(sentence) && !NEED_NOT.test(sentence);

/** Whether any whole sentence of a saved reply passes `test`. */
export const anySentence = (text: string, test: (sentence: string) => boolean) => sentences(text, true).done.some(test)
  || test(sentences(text, true).rest);

/** Whether this turn drops repeated requests: the host marked it, and the user did not just ask to go on. */
export const dropsConfirmationReminder = (asked: boolean, words: string) => asked && !ASSENT.test(words);

/**
 * The stream filter of one reply: push each delta and show what it returns; flush at the end. `drop` is read for every
 * sentence; while `active()` is false the filter passes text through (it may turn on between two model calls of a turn).
 */
export function replySentenceFilter(active: () => boolean, drop: (sentence: string) => boolean) {
  let buffer = '';
  const keep = (sentence: string) => !drop(sentence);
  return {
    push(delta: string): string {
      if (!active()) return delta;
      const { done, rest } = sentences(buffer + delta, false);
      buffer = rest;
      return done.filter(keep).join('');
    },
    flush(): string {
      if (!active()) return '';
      const { done, rest } = sentences(buffer, true);
      buffer = '';
      return [...done, rest].filter(keep).join('');
    },
    reset() { buffer = ''; },
  };
}

/** The confirmation-reminder filter alone (on when the turn drops repeated requests). */
export const confirmationReminderFilter = (active: boolean) => replySentenceFilter(() => active, asksForConfirmationCard);

/** The whole reply through the same filter (for a reply that was not streamed in pieces). */
export function dropConfirmationReminder(text: string): string {
  const filter = confirmationReminderFilter(true);
  return filter.push(text) + filter.flush();
}
