/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import { adminRouter } from './admin';

const admission = vi.hoisted(() => vi.fn());
vi.mock('../services/turn/admission/moduleModelAdmission', async original => ({
  ...(await original<typeof import('../services/turn/admission/moduleModelAdmission')>()), moduleModelAdmission: admission }));

const ADMIN = '00000000-0000-4000-8000-0000000000aa';
const M = '00000000-0000-4000-8000-000000000001', M2 = '00000000-0000-4000-8000-000000000002';
const SONNET = '00000000-0000-4000-8000-0000000000b1', OPUS = '00000000-0000-4000-8000-0000000000b2';

/** An administrator's caller whose modules all use `current` today; counts the module writes. */
function caller(current: string | null) {
  const writes = vi.fn();
  const profile = { id: ADMIN, role: 'admin', status: 'active', nickname: 'Admin', email: 'admin@example.com' };
  const scoped = { from: (table: string) => {
    const q: Record<string, unknown> = {};
    Object.assign(q, {
      select: () => q, eq: () => q,
      in: () => (writing ? q : Promise.resolve({ data: [{ model_id: current }, { model_id: current }], error: null })),
      single: async () => (table === 'profiles' ? { data: profile, error: null } : { data: { id: M }, error: null }),
      maybeSingle: async () => ({ data: { model_id: current }, error: null }),
      update: (data: unknown) => { writes(data); write(); return q; },
      insert: (data: unknown) => { writes(data); write(); return q; },
    });
    let writing = false;
    // A write's batch form ends in select('id'), awaited as it stands.
    const write = () => { writing = true; q.then = (done: (value: unknown) => void) => done({ data: [{ id: M }, { id: M2 }], error: null }); };
    return q;
  } };
  const context = { headers: new Headers(), user: { id: ADMIN, email: profile.email, app_metadata: { provider: 'email' }, user_metadata: {} },
    isEmailVerified: true, authProvider: 'email', supabase: scoped, supabaseAuth: scoped, supabasePublic: {},
    supabaseAdmin: scoped, hasSupabaseAdminPrivileges: true };
  return { api: adminRouter.createCaller(context as unknown as Parameters<typeof adminRouter.createCaller>[0]), writes };
}
const QWEN_REASON = '这个模型在 OpenRouter 上只有 阿里云 线路，当前账号只能走 Google AI Studio、Anthropic、OpenAI 的线路。';
const refused = { ok: false, reason: 'no_route', text: QWEN_REASON }, admitted = { ok: true };

describe('choosing a module\'s model in the back office (POSITIONING-FIX 2026-12-07)', () => {
  it('refuses a model without conversation admission, says why, and writes nothing', async () => {
    admission.mockReset().mockResolvedValue(refused);
    for (const call of [
      (f: ReturnType<typeof caller>) => f.api.updatePrompt({ id: M, modelId: OPUS }),
      (f: ReturnType<typeof caller>) => f.api.batchUpdatePrompts({ ids: [M, M2], patch: { modelId: OPUS } }),
      (f: ReturnType<typeof caller>) => f.api.createPrompt({ name: '定位', content: 'x', modelId: OPUS }),
    ]) {
      const f = caller(SONNET);
      const error = await call(f).catch((cause: unknown) => cause) as { code: string; message: string };
      expect(error.code).toBe('BAD_REQUEST');
      expect(error.message).toBe(QWEN_REASON);
      expect(f.writes).not.toHaveBeenCalled();
    }
    expect(admission).toHaveBeenCalledTimes(3);
  });

  it('saves an admitted model', async () => {
    admission.mockReset().mockResolvedValue(admitted);
    const f = caller(OPUS);
    await f.api.updatePrompt({ id: M, modelId: SONNET });
    expect(f.writes).toHaveBeenCalledWith(expect.objectContaining({ model_id: SONNET }));
  });

  it('does not check again a model the module already uses, so its other fields can still be edited', async () => {
    admission.mockReset().mockResolvedValue(refused);
    const f = caller(OPUS);
    await f.api.updatePrompt({ id: M, modelId: OPUS, description: '新的介绍' });
    await f.api.batchUpdatePrompts({ ids: [M, M2], patch: { modelId: OPUS } });
    expect(admission).not.toHaveBeenCalled();
    expect(f.writes).toHaveBeenCalledTimes(2);
  });
});
