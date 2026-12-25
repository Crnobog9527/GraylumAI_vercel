/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { appRouter } from '../root';
import { WORKSPACE_V3_KEY } from '../services/workspaceV3/access';
import { workspaceV3Router } from './workspaceV3';

const id = (n: number) => `40000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function fixture(options: { signedIn?: boolean; admin?: boolean } = {}) {
  const read: string[] = [];
  const rows = (table: string) => table === 'system_settings'
    ? { value: { version: 1, enabled: true, userIds: [id(1), id(2)] } }
    : { id: id(1), role: 'user', status: 'active', credits: 0, nickname: 'n' };
  const client = (name: string) => ({ rpc: async () => ({ data: null, error: null }), from: (table: string) => {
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
