/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it, vi } from 'vitest';
import { runChatTurn } from './chat';
import { runResumedTurn } from './resumeTurn';

const resumeRead = vi.hoisted(() => vi.fn());
vi.mock('./db', async importOriginal => ({
  ...await importOriginal<typeof import('./db')>(),
  turnDatabase: () => ({ resumeRead }),
}));
vi.mock('./chat', () => ({ runChatTurn: vi.fn() }));

it('resumes only the stored goal on the pilot route and keeps ordinary chats out', async () => {
  const goal = { businessId: '11111111-1111-4111-8111-111111111111', view: 'instagram' };
  const ids = { actorId: 'actor', sessionId: 'session', requestId: 'fresh' };
  const resume = { ...ids, resumeOf: 2, goalOnly: true };
  const deps = {} as never, emit = vi.fn();
  const saved = { input: { kind: 'chat', text: 'saved question', goal } };
  resumeRead.mockResolvedValueOnce(saved).mockResolvedValueOnce({ input: { kind: 'chat', text: 'other' } });
  await runResumedTurn(deps, resume, emit);
  expect(runChatTurn).toHaveBeenCalledWith(deps, {
    ...ids, goal, text: 'saved question', resume: { of: 2, read: saved },
  }, emit);
  await runResumedTurn(deps, resume, emit);
  expect(runChatTurn).toHaveBeenCalledOnce();
  expect(emit).toHaveBeenCalledWith({ type: 'error', code: 'TURN_RESUME_DENIED' });
});
