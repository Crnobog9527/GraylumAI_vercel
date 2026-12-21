/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { afterCut, shownSoFar } from './shownReply';

describe('the shown part of a cut-off reply, fit to save', () => {
  it('keeps what was shown, without trailing blanks', () => {
    expect(shownSoFar('第一段。\n\n第二段写到一半  \n')).toBe('第一段。\n\n第二段写到一半');
    expect(shownSoFar('Half an answer 😀')).toBe('Half an answer 😀');
  });
  it('drops the first half of an emoji the cut left at the end (never half a character)', () => {
    expect(shownSoFar('写到这里\ud83d')).toBe('写到这里');
    expect(shownSoFar('ok \ud83d').isWellFormed()).toBe(true);
  });
  it('is empty when nothing readable was shown', () => {
    expect(shownSoFar('')).toBe('');
    expect(shownSoFar(' \n\t')).toBe('');
    expect(shownSoFar('\ud83d')).toBe('');
  });
});

describe('a continuation saved after the reply the balance cut', () => {
  it('puts back the blank between two words the cut split (staging #2116 round 12: "no" + "big mess" was saved "nobig")', () => {
    expect('No rushing, no' + afterCut('No rushing, no', 'big mess.')).toBe('No rushing, no big mess.');
    expect(afterCut('label them,', 'and freeze them.')).toBe(' and freeze them.');
    expect(afterCut('in 20', 'seconds')).toBe(' seconds');
    expect(afterCut('it said “stop.”', 'Then')).toBe(' Then');
    expect(afterCut('Café', 'olé')).toBe(' olé');
  });
  it('adds nothing where the join already reads right or the language uses no blanks', () => {
    expect(afterCut('No rushing, no', ' big mess.')).toBe(' big mess.');
    expect(afterCut('No rushing, no ', 'big')).toBe('big');
    expect(afterCut('先展示成品，再', '逐步分装')).toBe('逐步分装');
    expect(afterCut('Step one:', '\n\n**33.**')).toBe('\n\n**33.**');
    expect(afterCut('the end', '。')).toBe('。');
    expect(afterCut('', 'Hello')).toBe('Hello');
  });
});
