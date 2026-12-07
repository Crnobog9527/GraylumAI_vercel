/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Since 2026-12-07 a step is confirmed in the positioning checklist on the right; the chat has no confirmation card. The
// coach must not be told to send the user to one, and the host still recognises (and stops repeating) the new request.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { asksForConfirmationCard } from '../turn/confirmationReminder';

const PROMPTS = ['agentTurnPrompt.ts', 'existingPositioning.ts', 'stepSummary.ts'];
const OLD = /确认卡|確認卡|confirmation[- ]cards?|(request|point to) the card/i;

describe('the coach is sent to the checklist, never to a chat confirmation card', () => {
  it.each(PROMPTS)('%s says nothing of a confirmation card', file => {
    const code = readFileSync(new URL(file, import.meta.url), 'utf8').split('\n').filter(line => !/^\s*(\/\/|\/?\*)/.test(line)).join('\n');
    expect(code).not.toMatch(OLD);
  });
  it('a request to confirm in the checklist counts as asking', () => {
    for (const sentence of ['请到右侧定位清单核对并确认。', '没问题的话去定位清单里确认这一步。', '右侧定位清单里点一下确认这一步就行。',
      '到右侧定位清单核对并确认就行。', '你到定位清单里核对一下。',
      'Please open the checklist on the right and confirm this step.']) expect(asksForConfirmationCard(sentence)).toBe(true);
    for (const sentence of ['你确认的目标已经记到右侧定位清单里了。', '定位清单会跟着更新。', 'The checklist updates as we talk.',
      '我已把材料整理到右侧定位清单，尚未确认的定价仍保留为建议。', '定价记到定位清单了，等你想好再确认。', '定位清单里那一点还没确认。',
      'You do not need to confirm anything in the checklist yet.', 'I added it to the checklist; nothing is confirmed.']) {
      expect(asksForConfirmationCard(sentence)).toBe(false);
    }
  });
});
