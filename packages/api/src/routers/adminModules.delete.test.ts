/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import { adminRouter } from './admin';

const ADMIN = '00000000-0000-4000-8000-0000000000aa';
const A = '00000000-0000-4000-8000-000000000001', B = '00000000-0000-4000-8000-000000000002';

/** An administrator's caller whose database answers the delete function with `answer` and counts plain table deletes. */
function caller(answer: { data?: unknown; error?: { code?: string; message?: string } | null }) {
  const rpc = vi.fn(async () => ({ data: answer.data ?? null, error: answer.error ?? null }));
  const tableDelete = vi.fn();
  // A plain delete ends in select('id'); the title lookup of a refused batch is select('id, title').in(...).
  const titles = [{ id: A, title: '新模块' }, { id: B, title: '社媒定位' }];
  const table = { delete: () => { tableDelete(); return table; }, in: () => table,
    select: (columns: string) => (columns === 'id, title'
      ? { in: async (_: string, wanted: string[]) => ({ data: titles.filter(row => wanted.includes(row.id)), error: null }) }
      : Promise.resolve({ data: [{ id: A }], error: null })) };
  const profile = { id: ADMIN, role: 'admin', status: 'active', nickname: 'Admin', email: 'admin@example.com' };
  const scoped = { from: () => { const q = { select: () => q, eq: () => q, single: async () => ({ data: profile, error: null }) }; return q; } };
  const context = { headers: new Headers(), user: { id: ADMIN, email: profile.email, app_metadata: { provider: 'email' }, user_metadata: {} },
    isEmailVerified: true, authProvider: 'email', supabase: scoped, supabaseAuth: scoped, supabasePublic: {},
    supabaseAdmin: { rpc, from: () => table }, hasSupabaseAdminPrivileges: true };
  return { remove: adminRouter.createCaller(context as unknown as Parameters<typeof adminRouter.createCaller>[0]).removePrompts, rpc, tableDelete };
}

describe('deleting modules from the back office', () => {
  it('asks the database function once, for the distinct modules, as the signed-in administrator', async () => {
    const f = caller({ data: { deleted: [A, B], blocked: [], archivedSkills: [A] } });
    await expect(f.remove({ ids: [A, B, A] })).resolves.toEqual({ success: true, deletedIds: [A, B] });
    expect(f.rpc).toHaveBeenCalledExactlyOnceWith('admin_delete_unused_modules', { p_actor_id: ADMIN, p_module_ids: [A, B] });
    expect(f.tableDelete).not.toHaveBeenCalled(); // the function is the only thing that deletes
  });

  it.each([
    ['conversations', '已经有用户用它对话过'], ['projects', '建了项目'], ['accounts', '绑定了账号'], ['drafts', '定位或稿件'],
    ['cards', '功能卡片'], ['other', '不是从后台发布'], ['chat', '普通聊天'], ['something-new', '还有别的记录在引用它'],
  ])('refuses a module that was used (%s) with the real reason and the way out, and deletes nothing', async (reason, words) => {
    const f = caller({ data: { deleted: [], blocked: [{ id: A, reason }], archivedSkills: [] } });
    const error = await f.remove({ ids: [A] }).catch((cause: unknown) => cause) as { code: string; message: string };
    expect(error.code).toBe('CONFLICT');
    expect(error.message).toContain(words);
    expect(error.message).toMatch(/^这个模块不能删除：/);
    expect(error.message).toContain('下架');
    expect(error.message).not.toMatch(/artifact_|_fkey|[0-9a-f]{8}-[0-9a-f]{4}/);
    expect(f.tableDelete).not.toHaveBeenCalled();
  });

  it('says none was deleted when one of several was used', async () => {
    const f = caller({ data: { deleted: [], blocked: [{ id: B, reason: 'conversations' }], archivedSkills: [] } });
    const error = await f.remove({ ids: [A, B] }).catch((cause: unknown) => cause) as { code: string; message: string };
    expect(error.code).toBe('CONFLICT');
    expect(error.message).toContain('本次一个都没有删除');
    // names the module that held the batch back, and only that one (Validation handoff step 5)
    expect(error.message).toContain('“社媒定位”不能删除（已经有用户用它对话过）');
    expect(error.message).not.toContain('新模块');
    expect(f.tableDelete).not.toHaveBeenCalled();
  });

  it('falls back to the plain delete only when the database does not have the function yet', async () => {
    for (const code of ['PGRST202', '42883']) {
      const f = caller({ error: { code } });
      await expect(f.remove({ ids: [A] })).resolves.toEqual({ success: true, deletedIds: [A] });
      expect(f.tableDelete).toHaveBeenCalledTimes(1);
    }
    // any other failure of the function is a failure: it must never turn into an unguarded table delete
    for (const code of ['42501', '55P03', '57014']) {
      const f = caller({ error: { code, message: 'private database detail' } });
      const error = await f.remove({ ids: [A] }).catch((cause: unknown) => cause);
      expect(JSON.stringify(error)).not.toContain('private database detail');
      expect(error).toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
      expect(f.tableDelete).not.toHaveBeenCalled();
    }
  });

  it('treats an answer it does not understand as a failure', async () => {
    const f = caller({ data: { deleted: 'all' } });
    await expect(f.remove({ ids: [A] })).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
    expect(f.tableDelete).not.toHaveBeenCalled();
  });
});
