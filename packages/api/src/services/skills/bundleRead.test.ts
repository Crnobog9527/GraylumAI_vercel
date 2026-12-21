/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { databaseSkillSource, pickerModules, PICKER_BINDINGS_AHEAD, readSkillBundles, requestAuthentication, type UserVisibleModule }
  from './databaseSource';
import { discoverSkills, packageHash, sha256 } from './loader';

// DB-PERF step 2: several modules' listings in one database call, each still checked there and on this side as a single read is.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const entry = '---\nname: demo\ndescription: Demo.\n---\nBody\n';
const manifestFor = (skillId: string, revisionId: string) => {
  const p = { packageId: skillId, revisionId, directoryName: 'demo', packageHash: '', tasks: {}, requiredCapabilities: [],
    files: [{ path: 'SKILL.md', bytes: Buffer.byteLength(entry), sha256: sha256(entry), mediaType: 'text/markdown' as const, requires: [] }] };
  p.packageHash = packageHash(p);
  return p;
};
const bundleFor = (skillId: string, revisionId: string) =>
  ({ manifest: manifestFor(skillId, revisionId), files: { 'SKILL.md': Buffer.from(entry).toString('base64') } });
const row = (n: number) => ({ id: id(n), active: true }) as unknown as UserVisibleModule;

function clients(answer: (name: string, args: Record<string, unknown>) => { data: unknown; error: unknown }, verified = true) {
  const getUser = vi.fn(async () => ({ data: { user: { id: id(9), email_confirmed_at: verified ? '2026-01-01T00:00:00Z' : null } }, error: null }));
  const user = { auth: { getUser } } as unknown as SupabaseClient;
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => answer(name, args));
  return { user, getUser, rpc, admin: { rpc } as unknown as SupabaseClient };
}

describe('readSkillBundles', () => {
  it('asks once for all modules, as the verified caller, and returns each answer in its place', async () => {
    const c = clients(() => ({ data: [bundleFor(id(101), id(201)), null], error: null }));
    const result = await readSkillBundles({ userClient: c.user, privateClient: c.admin, authentication: requestAuthentication(c.user),
      bundle: 'menu', items: [{ module: row(1), skillId: id(101) }, { module: row(2), skillId: id(102), revisionId: id(202) }] });
    expect(c.rpc).toHaveBeenCalledTimes(1);
    expect(c.rpc).toHaveBeenCalledWith('read_skill_packages', { p_actor_id: id(9), p_bundle: -1, p_items: [
      { moduleId: id(1), skillId: id(101), revisionId: null }, { moduleId: id(2), skillId: id(102), revisionId: id(202) }] });
    expect(result?.[0]).toMatchObject({ manifest: { revisionId: id(201) } });
    expect(result?.[1]).toBeNull();
  });

  it('reads nothing for a caller without a verified email, and leaves an older database to the single reads', async () => {
    const unverified = clients(() => ({ data: [], error: null }), false);
    expect(await readSkillBundles({ userClient: unverified.user, privateClient: unverified.admin,
      authentication: requestAuthentication(unverified.user), bundle: 'chat', items: [{ module: row(1), skillId: id(101) }] })).toBeUndefined();
    expect(unverified.rpc).not.toHaveBeenCalled();
    const older = clients(() => ({ data: null, error: { code: 'PGRST202' } }));
    expect(await readSkillBundles({ userClient: older.user, privateClient: older.admin, authentication: requestAuthentication(older.user),
      bundle: 'chat', items: [{ module: row(1), skillId: id(101) }] })).toBeUndefined();
    // A malformed answer (wrong length) is not trusted either.
    const short = clients(() => ({ data: [], error: null }));
    expect(await readSkillBundles({ userClient: short.user, privateClient: short.admin, authentication: requestAuthentication(short.user),
      bundle: 'menu', items: [{ module: row(1), skillId: id(101) }] })).toBeUndefined();
  });
});

describe('a source given its prefetched listing', () => {
  it('lists and discovers from it without another database call', async () => {
    const c = clients(() => { throw new Error('no single read expected'); });
    const source = databaseSkillSource({ userClient: c.user, privateClient: c.admin, moduleId: id(1), skillId: id(101), bundle: 'menu',
      userVisibleModule: row(1), prefetched: Promise.resolve(bundleFor(id(101), id(201))) });
    const [descriptor] = await source.list();
    expect(descriptor?.revisionId).toBe(id(201));
    expect((await discoverSkills(source)).map(skill => skill.public.name)).toEqual(['demo']);
    expect(c.rpc).not.toHaveBeenCalled();
  });

  it('is refused when the database refused that package, and reads alone when there was no answer', async () => {
    const c = clients((_name, args) => ({ data: args.p_max_bytes === -1 ? bundleFor(id(101), id(201)) : null, error: null }));
    const refused = databaseSkillSource({ userClient: c.user, privateClient: c.admin, moduleId: id(1), skillId: id(101), bundle: 'menu',
      userVisibleModule: row(1), prefetched: Promise.resolve(null) });
    await expect(refused.list()).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    expect(c.rpc).not.toHaveBeenCalled();
    const alone = databaseSkillSource({ userClient: c.user, privateClient: c.admin, moduleId: id(1), skillId: id(101), bundle: 'menu',
      userVisibleModule: row(1), prefetched: Promise.resolve(undefined) });
    expect((await alone.list())[0]?.revisionId).toBe(id(201));
    expect(c.rpc).toHaveBeenCalledTimes(1);
    expect(c.rpc.mock.calls[0]?.[0]).toBe('read_skill_package');
  });
});

describe('pickerModules', () => {
  // A fake query builder: records the filters asked for and answers with the rows given.
  function table(rows: () => Array<Record<string, unknown>>, calls: string[]) {
    const chain: Record<string, unknown> = {};
    let filter: string[] | undefined;
    for (const name of ['select', 'eq', 'order']) chain[name] = () => chain;
    chain.in = (_column: string, ids: string[]) => { filter = ids; calls.push('in'); return chain; };
    chain.limit = () => { calls.push('limit'); return chain; };
    chain.then = (resolve: (value: unknown) => unknown) => resolve({ data: rows().filter(row => !filter || filter.includes(row.id as string)), error: null });
    return { from: () => chain } as unknown as SupabaseClient;
  }
  const binding = (n: number) => ({ id: id(n), skill_id: id(100 + n), title: 'M' + n, model_id: null, required_member_level: null });

  it('reads the bindings alongside the visible list and returns only the visible modules\' rows', async () => {
    const userCalls: string[] = [], adminCalls: string[] = [];
    const user = table(() => [{ id: id(2), active: true }], userCalls), admin = table(() => [binding(1), binding(2), binding(3)], adminCalls);
    const result = await pickerModules(user, admin);
    expect(result.modules?.data?.map(row => row.id)).toEqual([id(2)]);
    expect(adminCalls).toEqual(['limit']);
  });

  it('falls back to reading by the visible IDs when more active modules exist than are read ahead', async () => {
    const adminCalls: string[] = [];
    const many = Array.from({ length: PICKER_BINDINGS_AHEAD + 1 }, (_, i) => binding(i + 1));
    const user = table(() => [{ id: id(5), active: true }], []), admin = table(() => many, adminCalls);
    const result = await pickerModules(user, admin);
    expect(result.modules?.data?.map(row => row.id)).toEqual([id(5)]);
    expect(adminCalls).toEqual(['limit', 'in']);
  });
});
