/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { copyUpdate, draftReadFailure } from './draft-read';
it('does not discard cached drafts on service or transport failures, but hides inaccessible data', () => {
  expect(draftReadFailure('INTERNAL_SERVER_ERROR')).toBeNull();
  expect(draftReadFailure()).toBeNull();
  for (const code of ['FORBIDDEN','UNAUTHORIZED','NOT_FOUND']) expect(draftReadFailure(code)).toBeTruthy();
});
it('announces a saved correction only when the checklist changed', () => {
  const after = { s: { schema: [], values: { profile_kit: { status: 'provisional' as const, nature: 'decision' as const, value: '【简介定稿】原文【完】' } } } };
  expect(copyUpdate({}, after)).toContain('原文');
  expect(copyUpdate(after, after)).toBeNull();
});
