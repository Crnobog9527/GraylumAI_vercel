/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { afterEach, expect, it, vi } from 'vitest';
import { choiceForStep, readLatest, rememberLatest, type Choice } from '../choice';

// Columns: 2 short, 2 enough, 3 short, 3 enough. Never fall back to an older choice.
const table = {
  keywords: [true, true, true, true],
  continue: [true, true, true, true],
  generate: [true, false, false, false],
} as const;
const actions = { unsent: 'send', failed: 'send', unknown: 'locked', sent: undefined } as const;
const kinds = ['keywords', 'continue', 'generate'] as const;
const row = (kind: Choice['kind']): Choice => ({ kind, id: kind + '-id', text: kind + '-text' });

afterEach(() => vi.unstubAllGlobals());

for (const kind of kinds) for (const step of [2, 3] as const) for (const enough of [false, true]) {
  for (const state of ['unsent', 'failed', 'unknown', 'sent'] as const) {
    for (const tab of ['reload', 'new']) for (const order of ['first', 'last']) {
      it([kind,step,enough?'enough':'short',state,tab,order].join(' '), () => {
        const newest = row(kind);
        const other = row(kind === 'keywords' ? 'generate' : 'keywords');
        const choices = order === 'first' ? [newest, other] : [other, newest];
        const origin = new Map<string, string>();
        const storage = () => ({
          setItem: (k: string, v: string) => origin.set(k, v),
          getItem: (k: string) => origin.get(k) ?? null,
        });
        vi.stubGlobal('localStorage', storage());
        rememberLatest('session', { step, id: other.id });
        rememberLatest('session', { step, id: newest.id });
        rememberLatest('other-session', { step, id: other.id });
        if (tab === 'new') vi.stubGlobal('localStorage', storage());
        const latest = readLatest('session');
        expect(latest).toEqual({ step, id: newest.id });
        const result = choiceForStep(choices, latest, step, enough,
          id => id === newest.id && state === 'sent', state === 'unknown');
        const expected = table[kind][(step - 2) * 2 + Number(enough)] && actions[state];
        expect(result).toEqual(expected ? { ...newest, action: expected } : undefined);
        expect(choiceForStep(choices, latest, step === 2 ? 3 : 2, enough, () => false, false)).toBeUndefined();
        expect(choiceForStep([other], latest, step, enough, () => false, false)).toBeUndefined();
      });
    }
  }
}
it('does not guess the confirmation order or carry an unscoped choice to step three', () => {
  const one = row('keywords');
  expect(choiceForStep([one], null, 2, true, () => false, false)?.id).toBe(one.id);
  expect(choiceForStep([one, row('generate')], null, 2, false, () => false, false)).toBeUndefined();
  expect(choiceForStep([one], null, 3, false, () => false, false)).toBeUndefined();
});
