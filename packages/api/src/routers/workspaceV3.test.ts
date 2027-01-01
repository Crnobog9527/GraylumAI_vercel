/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { appRouter } from '../root';
import { WORKSPACE_V3_KEY } from '../services/workspaceV3/access';
import { workspaceV3Router } from './workspaceV3';

const id = (n: number) => `40000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function fixture(options: { signedIn?: boolean; admin?: boolean; listed?: boolean; answer?: unknown } = {}) {
  const read: string[] = [];
  const rows = (table: string) => table === 'system_settings'
    ? { value: { version: 1, enabled: true, userIds: [id(options.listed === false ? 3 : 1), id(2)] } }
    : { id: id(1), role: 'user', status: 'active', credits: 0, nickname: 'n' };
  const client = (name: string) => ({ rpc: async (fn: string, args: unknown) => {
    if (fn !== 'workspace_v3_summary') return { data: null, error: null };
    read.push(`${name}:${fn}:${JSON.stringify(args)}`);
    return { data: options.answer ?? null, error: null };
  }, from: (table: string) => {
    read.push(`${name}:${table}`);
    const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: rows(table), error: null }),
      single: async () => ({ data: rows(table), error: null }) };
    return query;
  } });
  const user = client('user');
  const caller = workspaceV3Router.createCaller({ headers: new Headers(),
    user: options.signedIn === false ? null : { id: id(1), app_metadata: { provider: 'email' }, user_metadata: { email_verified: true } },
    isEmailVerified: true, authProvider: 'email', supabase: user, supabaseAuth: user, supabasePublic: {},
    supabaseAdmin: client('admin'), hasSupabaseAdminPrivileges: options.admin ?? true } as never);
  return { caller, read };
}

describe('workspaceV3.access', () => {
  it('is registered on the app router', () => {
    expect(Object.keys(appRouter._def.procedures)).toContain('workspaceV3.access');
  });
  it('tells a listed user yes and never sends the list, reading the setting with the service role', async () => {
    const f = fixture();
    expect(await f.caller.access()).toEqual({ enabled: true });
    expect(f.read.filter(entry => entry.endsWith(':system_settings'))).toEqual(['admin:system_settings']);
  });
  it('is off without a service-role client and refuses a signed-out caller', async () => {
    expect(await fixture({ admin: false }).caller.access()).toEqual({ enabled: false });
    const signedOut = fixture({ signedIn: false });
    await expect(signedOut.caller.access()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(signedOut.read).toEqual([]);
  });
});

describe('workspaceV3.summary', () => {
  const post = (work: number, platform: string, on: string, reach: number | null) => ({ work: id(work), platform, on, reach, likes: null });
  const answer = { brands: [{ id: id(10), name: 'b', asOf: '2026-12-26',
    platforms: [{ platform: 'x', name: 'n', handle: null, fans: null, weekNewFans: null, readOn: null }],
    sent: [post(20, 'x', '2026-12-02', 5), post(21, 'x', '2026-12-03', null), post(20, 'tiktok', '2026-12-04', 0)] }] };
  const asked = (read: string[]) => read.filter(entry => entry.includes('workspace_v3_summary'));

  it('exposes the goal coach only for the admitted user in the local simulation', async () => {
    try {
      for (const [key,value] of Object.entries({ NODE_ENV:'development', SIM_KEEP_COMPILED:'1', WORKSPACE_GOAL_COACH:'1',
        SIM_ORIGIN:'http://127.0.0.1:5011', NEXT_PUBLIC_APP_URL:'http://127.0.0.1:5012', NEXT_PUBLIC_SUPABASE_URL:'http://127.0.0.1:5013' })) {
        vi.stubEnv(key,value);
      }
      expect(await fixture({ answer }).caller.summary()).toMatchObject({ goalCoachActor: id(1) });
      await expect(fixture({ listed: false, answer }).caller.summary()).rejects.toMatchObject({ code: 'FORBIDDEN' });
      vi.stubEnv('WORKSPACE_GOAL_COACH', '0');
      expect(await fixture({ answer }).caller.summary()).not.toHaveProperty('goalCoachActor');
      vi.stubEnv('WORKSPACE_GOAL_COACH', '1');
      vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://example.test');
      expect(await fixture({ answer }).caller.summary()).not.toHaveProperty('goalCoachActor');
    } finally { vi.unstubAllEnvs(); }
  });

  it('reads the signed-in user with the service role and puts one work\'s posts together; a missing number stays missing', async () => {
    const f = fixture({ answer });
    const { source, brands: [brand] } = await f.caller.summary();
    expect(source).toBe('live');
    expect(brand).toMatchObject({ id: id(10), asOf: '2026-12-26' });
    expect(brand).not.toHaveProperty('sent');
    expect(brand.works.map(work => [work.id, work.publications.map(p => [p.platform, p.reach])]))
      .toEqual([[id(20), [['x', 5], ['tiktok', 0]]], [id(21), [['x', null]]]]);
    expect(asked(f.read)).toEqual([`admin:workspace_v3_summary:{"a":"${id(1)}"}`]);
  });
  it('refuses who is not on the list, a server without the service role and a signed-out caller, before any read', async () => {
    for (const [options, code] of [[{ listed: false }, 'FORBIDDEN'], [{ admin: false }, 'FORBIDDEN'], [{ signedIn: false }, 'UNAUTHORIZED']] as const) {
      const f = fixture({ ...options, answer });
      await expect(f.caller.summary()).rejects.toMatchObject({ code });
      expect(asked(f.read)).toEqual([]);
    }
  });
  it('fails instead of showing an answer it does not understand', async () => {
    for (const bad of [null, { brands: [{ ...answer.brands[0], extra: 1 }] }, { brands: [{ ...answer.brands[0], sent: [post(20, 'rednote', '2026-12-02', 1)] }] }]) {
      await expect(fixture({ answer: bad }).caller.summary()).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR', message: 'WORKSPACE_V3_UNAVAILABLE' });
    }
  });
});

/**
 * The browser can query system_settings itself, under row level security. Every SELECT policy left after all migrations must name
 * the keys it opens (or be for administrators), and none may name this one: the row carries user ids.
 */
describe('the workspace_v3 row under row level security', () => {
  const directory = new URL('../../../db/migrations/', import.meta.url);
  const policies = new Map<string, string>();
  const statement = /(DROP|CREATE)\s+POLICY\s+(?:IF\s+EXISTS\s+)?"?(\w+)"?\s+ON\s+(?:public\.)?system_settings\b([^;$]*)/gi;
  for (const file of readdirSync(directory).filter(name => /^\d{4}.*\.sql$/.test(name)).sort()) {
    const sql = readFileSync(new URL(file, directory), 'utf8').replace(/--.*$/gm, '');
    for (const [, action, name, body] of sql.matchAll(statement)) {
      if (action.toUpperCase() === 'DROP') policies.delete(name); else policies.set(name, body);
    }
  }
  it('finds the policies in force (the same names as the database fingerprint)', () => {
    const built = readFileSync(new URL('../../../db/tests/baseline/built-fingerprint.json', import.meta.url), 'utf8');
    const names = [...built.matchAll(/"pol:system_settings\.(\w+)"/g)].map(match => match[1]);
    expect([...policies.keys()].sort()).toEqual(names.filter(name => name !== 'account_open_required').sort());
  });
  it('is not opened to ordinary users by any of them', () => {
    for (const [name, body] of policies) {
      expect(body, name).not.toContain(WORKSPACE_V3_KEY);
      expect(/\bkey\s*(=|IN\s*\()/i.test(body) || /role\s*=\s*'admin'/i.test(body), name).toBe(true);
      expect(body, name).not.toMatch(/auth\.uid\(\)\s+is\s+not\s+null/i);
    }
  });
});
