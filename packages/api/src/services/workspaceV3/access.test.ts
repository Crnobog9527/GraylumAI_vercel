/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { readWorkspaceV3Access, workspaceV3Allows, WORKSPACE_V3_KEY, WORKSPACE_V3_MAX_USERS } from './access';

const id = (n: number) => `40000000-0000-4000-8000-${String(n).padStart(12, 'a')}`;
const on = (...userIds: string[]) => ({ version: 1, enabled: true, userIds });

describe('workspaceV3Allows', () => {
  it('opens for a listed user only, whatever the case of the id', () => {
    expect(workspaceV3Allows(on(id(1), id(2)), id(2))).toBe(true);
    expect(workspaceV3Allows(on(id(1).toUpperCase()), id(1))).toBe(true);
    expect(workspaceV3Allows(JSON.stringify(on(id(1))), id(1))).toBe(true);
    expect(workspaceV3Allows(on(id(1)), id(3))).toBe(false);
    expect(workspaceV3Allows(on(), id(1))).toBe(false);
  });
  it('is off when switched off, even for a listed user', () => {
    expect(workspaceV3Allows({ ...on(id(1)), enabled: false }, id(1))).toBe(false);
  });
  it.each([
    ['missing', undefined], ['null', null], ['not JSON', '{'], ['a bare true', true], ['an array', [id(1)]],
    ['another version', { ...on(id(1)), version: 2 }], ['an unknown field', { ...on(id(1)), everyone: true }],
    ['enabled as text', { ...on(id(1)), enabled: 'true' }], ['a bad id beside a good one', on(id(1), 'all')],
    ['no list', { version: 1, enabled: true }],
    ['too many users', on(...Array.from({ length: WORKSPACE_V3_MAX_USERS + 1 }, () => id(1)))],
  ])('is off when the value is %s', (_name, value) => {
    expect(workspaceV3Allows(value, id(1))).toBe(false);
  });
});

describe('readWorkspaceV3Access', () => {
  function database(answer: () => Promise<{ data: unknown; error: unknown }>) {
    const eq = vi.fn(() => ({ maybeSingle: answer }));
    return { eq, db: { from: () => ({ select: () => ({ eq }) }) } as unknown as SupabaseClient };
  }
  it('reads its one row and returns nothing but the answer', async () => {
    const { db, eq } = database(async () => ({ data: { value: on(id(1)) }, error: null }));
    expect(await readWorkspaceV3Access(db, id(1))).toEqual({ enabled: true });
    expect(await readWorkspaceV3Access(db, id(2))).toEqual({ enabled: false });
    expect(eq).toHaveBeenCalledWith('key', WORKSPACE_V3_KEY);
  });
  it('is off when there is no row', async () => {
    expect(await readWorkspaceV3Access(database(async () => ({ data: null, error: null })).db, id(1))).toEqual({ enabled: false });
  });
  it('reports a failed read without exposing the setting or database error', async () => {
    const failure = { code: 'SERVICE_UNAVAILABLE', message: 'WORKSPACE_ACCESS_UNAVAILABLE' };
    const { db } = database(async () => ({ data: { value: on(id(1)) }, error: { message: 'private' } }));
    await expect(readWorkspaceV3Access(db, id(1))).rejects.toMatchObject(failure);
    await expect(readWorkspaceV3Access(database(async () => { throw new Error('down'); }).db, id(1)))
      .rejects.toMatchObject(failure);
  });
});
