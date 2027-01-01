/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { beforeEach, expect, it, vi } from 'vitest';
import { voiceRouter } from './voice';

const mocks = vi.hoisted(() => ({ access: vi.fn(), gate: vi.fn(), state: vi.fn() }));
vi.mock('../services/workspaceV3/access', () => ({ readWorkspaceV3Access: mocks.access }));
vi.mock('../services/firstLoopAccess', () => ({ workVersionsOn: mocks.gate }));
vi.mock('../services/voice/state', async original => ({
  ...await original<object>(), voiceService: () => ({ state: mocks.state }),
}));

const id = '41000000-0000-4000-8000-000000000001';
const row = { id, role: 'user', status: 'active', credits: 0, nickname: 'n' };
const query = { select: () => query, eq: () => query, single: async () => ({ data: row, error: null }) };
const db = { from: () => query };
const caller = voiceRouter.createCaller({ headers: new Headers(), user: { id, app_metadata: { provider: 'email' },
  user_metadata: { email_verified: true } }, isEmailVerified: true, authProvider: 'email', supabase: db,
  supabaseAuth: db, supabaseAdmin: db, hasSupabaseAdminPrivileges: true } as never);

beforeEach(() => {
  mocks.gate.mockReturnValue(true);
  mocks.state.mockResolvedValue({ enabled: true });
  mocks.access.mockReset();
});
it.each([true, false])('honors workspace admission %s for article selection', async enabled => {
  mocks.access.mockResolvedValue({ enabled });
  expect(await caller.state()).toEqual({ enabled: true, selectionEnabled: enabled });
  expect(mocks.access).toHaveBeenCalledWith(db, id);
});
it('skips the list entirely when disabled', async () => {
  mocks.gate.mockReturnValue(false);
  expect(await caller.state()).toEqual({ enabled: true, selectionEnabled: false });
  expect(mocks.access).not.toHaveBeenCalled();
});
it('only degrades state when the list fails, leaving preview and apply blocked', async () => {
  mocks.access.mockRejectedValue(Error('unavailable'));
  expect(await caller.state()).toEqual({ enabled: true, selectionEnabled: false });
  await expect(caller.selectionPreview({ businessId: id, chosen: [
    { documentId: id, contentVersion: 1, accessRevision: '1' },
  ] })).rejects.toThrow('unavailable');
  await expect(caller.selectionApply({ kind: 'start', requestId: id })).rejects.toThrow('unavailable');
  expect(mocks.access).toHaveBeenCalledTimes(3);
});
