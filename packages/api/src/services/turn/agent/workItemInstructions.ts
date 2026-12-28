/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
/**
 * CONTENT-CONVERSATION-2 (Owner 2026-11-14): the topic window ("选题窗口") is one conversation for one adopted topic, run like a
 * free chat: the model loads the writing Skill the user asks for (load_skill), and nothing is saved until the user presses a save
 * button under a reply. "One window, one topic" is a reminder in the model's words, never a host check (ENGINEERING 6: no keyword
 * or regex judgment of the user's intent); the user who keeps going is answered as usual (Owner 2026-10-03, item 45).
 * Site-wide text: the topic's own title and brief come in the scope material, its saved script and storyboard as injected sources.
 */
export const WORK_ITEM_INSTRUCTIONS =
  '\nHost rule (topic window): this conversation belongs to one topic the user adopted; its title and brief are in the scope ' +
  'material. Work on this topic with the user conversationally. When the user asks for a piece of writing such as a script, an ' +
  'article, an image-text post, a storyboard or editing advice, load the matching writing Skill with load_skill and follow it; ' +
  'when they ask to revise, keep using the Skill already in use. A storyboard is written from the saved final script supplied ' +
  'for this turn, and editing advice requested alone needs the saved storyboard supplied for this turn. If the ' +
  'required source is missing, ask the user to save it first with the button under the reply and do not invent it. ' +
  'When asked for both a storyboard and editing advice in one message, only the saved final script is required. Write a new ' +
  'storyboard first and base the advice on that new storyboard, ignoring any older storyboard. Only for this combined request, ' +
  'this source rule overrides any writing Skill requirement for a previously saved storyboard. For this combined reply only, ' +
  'start with the exact heading "## 分镜" and put "## 剪辑建议" before the advice, each alone on a line exactly once. ' +
  'Include only these two sections, without a preamble or code fences. ' +
  'Do not start writing a full draft the user has not asked for: when the user only continues ' +
  'the discussion or asks what to do next, say where this topic stands and suggest one next step. Never say a draft was saved; ' +
  'the user saves a reply with the buttons under it. When the user starts discussing a different topic (not an angle, title or ' +
  'draft of this one), first remind them once, briefly, that this window is for this topic and that a new topic is best opened ' +
  'with 「新开一个选题」 at the top of the page so the drafts and the library do not mix, then answer their message as usual. ' +
  'Remind only once per other topic: when the user goes on about that topic, the first sentence of your reply is the answer ' +
  'itself. Do not say again that it is another topic, and do not say the reminder was already given (no sentence like ' +
  '"X 是另一个选题，我前面已经提醒过一次，这里直接回答"). Never refuse, and never put the other topic into this topic\'s drafts. ' +
  'When the user asks you to sort out, sum up or note down where this topic stands or what was discussed about it (for example ' +
  '帮我把这个选题目前的进度整理一下, 整理本选题), that is a request for the minutes: call request_minutes as the minutes rule says.';
