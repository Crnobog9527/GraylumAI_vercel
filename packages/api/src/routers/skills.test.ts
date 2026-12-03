import { describe, expect, it, vi } from 'vitest';
import { skillsRouter } from './skills';

const ID = '00000000-0000-4000-8000-000000000011';
const MODULE = '00000000-0000-4000-8000-000000000001';
const calls: [string, Record<string, unknown> | undefined][] = [
  ['list', undefined], ['archive', { id: ID }], ['bindModule', { id: MODULE, skillId: ID }], ['moduleBindings', undefined],
];
function setup(role = 'admin', results: unknown[] = [{ id: ID }], privileges = true) {
  const operations: unknown[][] = [];
  const db = { from: vi.fn((table: string) => {
    const resolve = () => {
      const result = results.shift();
      return result && typeof result === 'object' && 'error' in result ? result : { data: result, error: null, count: 1 };
    };
    const q: any = {
      select: (...args: unknown[]) => { operations.push([table, 'select', ...args]); return q; },
      insert: (payload: unknown) => { operations.push([table, 'insert', payload]); return q; },
      update: (payload: unknown) => { operations.push([table, 'update', payload]); return q; },
      eq: (...args: unknown[]) => { operations.push([table, 'eq', ...args]); return q; },
      order: () => q, range: () => q, limit: () => q,
      single: async () => resolve(),
      then: (onResolve: (result: unknown) => unknown) => Promise.resolve(resolve()).then(onResolve),
    };
    return q;
  }), rpc: vi.fn().mockImplementation(async (name: string) => ({ data: name === 'is_text_skill_executable' ? true : [{ skill_id: ID }], error: null })) };
  const authDb = { from: () => {
    const q = { select: () => q, eq: () => q, single: async () => ({ data: {
      id: 'admin-user', role, status: 'active', email: 'admin@example.com', nickname: 'Admin',
    }, error: null }) };
    return q;
  } };
  const caller = skillsRouter.createCaller({
    headers: new Headers(), user: role === 'anonymous' ? null : {
      id: 'admin-user', email: 'admin@example.com', app_metadata: { provider: 'email' }, user_metadata: {},
    },
    isEmailVerified: true, authProvider: 'email', supabase: authDb, supabaseAuth: authDb,
    supabasePublic: {}, supabaseAdmin: db, hasSupabaseAdminPrivileges: privileges,
  } as any);
  return { caller, db, operations };
}

describe('skillsRouter actual admin authorization', () => {
  it.each(calls)('rejects ordinary user for %s before accessing privileged data', async (name, input) => {
    const { caller, db } = setup('user');
    await expect((caller as any)[name](input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.from).not.toHaveBeenCalled(); expect(db.rpc).not.toHaveBeenCalled();
  });
  it.each(calls)('rejects anonymous access for %s', async (name, input) => {
    const { caller, db } = setup('anonymous');
    await expect((caller as any)[name](input)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(db.from).not.toHaveBeenCalled(); expect(db.rpc).not.toHaveBeenCalled();
  });
  it('rejects admin when service role is absent', async () => {
    const { caller, db } = setup('admin', [], false);
    await expect(caller.list()).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
    expect(db.from).not.toHaveBeenCalled();
  });
  it.each(calls)('allows admin to execute %s using the privileged client', async (name, input) => {
    const results = name === 'bindModule' ? [{ id: ID, status: 'published' }, { id: MODULE, skill_id: ID }] : [{ id: ID }];
    const { caller, db } = setup('admin', results);
    await (caller as any)[name](input);
    expect(db.from.mock.calls.length + db.rpc.mock.calls.length).toBeGreaterThan(0);
  });
});

describe('skillsRouter contract writes', () => {
  it('archives with server-owned audit fields', async () => {
    const { caller, operations } = setup();
    await caller.archive({ id: ID });
    expect(operations).toContainEqual(['skills', 'update', expect.objectContaining({ status: 'archived', archived_by: 'admin-user', archived_at: expect.any(String) })]);
  });
  it('rebinds only an off-the-shelf module, and only to a published Skill', async () => {
    const binding = setup('admin', [{ id: ID, status: 'published' }, { id: MODULE }]);
    await binding.caller.bindModule({ id: MODULE, skillId: ID });
    expect(binding.operations).toContainEqual(['modules', 'eq', 'active', false]);
    for (const status of ['draft', 'archived']) {
      const refused = setup('admin', [{ id: ID, status }]);
      await expect(refused.caller.bindModule({ id: MODULE, skillId: ID })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: '只能绑定已发布的 Skill' });
      expect(refused.operations.some(operation => operation[1] === 'update')).toBe(false);
    }
    const unbinding = setup('admin', [{ id: MODULE }]);
    await unbinding.caller.bindModule({ id: MODULE, skillId: null });
    expect(unbinding.operations).toContainEqual(['modules', 'update', { skill_id: null }]);
  });
  it('lists every module binding for the archive impact, and says when the list is not whole', async () => {
    const rows = [{ id: MODULE, title: '定位', skill_id: ID, active: true }];
    const whole = setup('admin', [rows]);
    await expect(whole.caller.moduleBindings()).resolves.toEqual({ modules: rows, complete: true });
    expect(whole.operations).toContainEqual(['modules', 'select', 'id, title, skill_id, active', { count: 'exact' }]);
    // no category or page filter: the read is not narrowed to what a table happens to show
    expect(whole.operations.some(operation => operation[0] === 'modules' && operation[1] === 'eq')).toBe(false);
    const partial = setup('admin', [{ data: rows, error: null, count: 800 }]);
    await expect(partial.caller.moduleBindings()).resolves.toMatchObject({ complete: false });
  });
  // The text-Skill procedures (create, editDraft, publish, get, listModules, createModule, setModuleActive) were removed
  // with the page that called them: no runtime path executes a text Skill any more.
  it('no longer offers the text-Skill procedures', () => {
    for (const name of ['create', 'editDraft', 'publish', 'get', 'listModules', 'createModule', 'setModuleActive'])
      expect(skillsRouter._def.procedures).not.toHaveProperty(name);
  });
  it('reports DB failure without private database details', async () => {
    const { caller } = setup('admin', [{ data: null, error: { message: 'secret database URL' } }]);
    await expect(caller.archive({ id: ID })).rejects.toMatchObject({ message: '归档失败' });
  });
});

// New publication/read endpoints must reject unauthorized callers before validation or database access.
describe('module Skill administration authorization', () => {
  it.each(['anonymous', 'user'])('denies %s access to package configuration', async role => {
    const { caller, db } = setup(role);
    await expect(caller.readModule({ id: MODULE })).rejects.toMatchObject({ code: role === 'anonymous' ? 'UNAUTHORIZED' : 'FORBIDDEN' });
    await expect(caller.saveModule({} as any)).rejects.toMatchObject({ code: role === 'anonymous' ? 'UNAUTHORIZED' : 'FORBIDDEN' });
    expect(db.rpc).not.toHaveBeenCalled(); expect(db.from).not.toHaveBeenCalled();
  });
  it('reads configuration only with the authenticated administrator identity', async () => {
    const { caller, db } = setup(); await caller.readModule({ id: MODULE });
    expect(db.rpc).toHaveBeenCalledWith('admin_read_skill_module', { p_actor_id: 'admin-user', p_module_id: MODULE });
  });
});
