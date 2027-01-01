/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it, vi } from 'vitest';
import { afterCoachEdit } from './coachPause';

const id = '22222222-2222-4222-8222-222222222222';
vi.mock('../opc/businessArchive', () => ({ listBusinesses: async () => [{ drafts: [{ draftId: id, sessionId: id }] }] }));
vi.mock('../coachAccess', async importOriginal => ({
  ...await importOriginal<typeof import('../coachAccess')>(),
  coachEnabled: () => true, reservedCoach: async () => ({ enabled: true }),
  coachAccess: async () => ({ moduleId: id, stepIds: ['step'], stepId: 'step',
    bound: { sessionId: id, projectId: id, roundId: id, version: 2 } }),
}));

const paused = { kind: 'mentor', state: 'paused', pauseReason: 'waiting_credits', turnId: 42 };
function race(at: string, remaining: typeof paused | null, message = 'TURN_RESUME_DENIED') {
  let activeTurn: typeof paused | null = paused;
  const rpc = vi.fn(async (name: string) => {
    if (name === 'turn_session_view') return { data: { activeTurn } };
    if (name === at) {
      // The other request finishes after the initial view but before this RPC checks the turn.
      activeTurn = remaining;
      return { error: { message } };
    }
    if (name === 'turn_resume_read') return { data: { kind: 'mentor', calls: [], decided: false,
      limits: { model: 1, paidTools: 0, freeTools: 0, decisions: 0 },
      input: { kind: 'mentor', requestId: id, stepId: 'step', moduleId: id, text: 'hello', organizeAfter: true,
        coach: { businessId: id, projectId: id, draftId: id, roundId: id, version: 1 } } } };
    throw Error(name);
  });
  return { run: afterCoachEdit({ rpc } as never, {} as never, id, id), rpc };
}

it.each(['turn_resume_read', 'turn_close'])('rechecks the same pause after a race at %s', async at => {
  const { run, rpc } = race(at, null);
  await expect(run).resolves.toBeUndefined();
  expect(rpc.mock.calls.map(([name]) => name).at(-1)).toBe('turn_session_view');
  expect(rpc.mock.calls.filter(([name]) => name === at)).toHaveLength(1);
  await expect(race(at, { ...paused, turnId: 43 }).run).resolves.toBeUndefined();
  await expect(race(at, paused).run).rejects.toThrow('TURN_RESUME_DENIED');
  await expect(race(at, null, 'TURN_DATABASE_UNAVAILABLE').run).rejects.toThrow('TURN_DATABASE_UNAVAILABLE');
});
