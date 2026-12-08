/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { beforeEach, expect, it, vi } from 'vitest';

const runner = vi.hoisted(() => ({ estimateAdmission: vi.fn(), startAdmission: vi.fn(), cancelAdmission: vi.fn() }));
const status = vi.hoisted(() => ({ admissionStatus: vi.fn() }));
vi.mock('../services/modelAdmission/runner', () => runner);
vi.mock('../services/modelAdmission/status', () => status);
import { modelAdmissionRouter } from './modelAdmission';

const MODEL = '00000000-0000-4000-8000-000000000001';
const RUN = '00000000-0000-4000-8000-0000000000aa';

function caller(role: 'admin' | 'user') {
  const db = { from(table: string) {
    if (table !== 'profiles') throw new Error(table);
    return { select() { return this; }, eq() { return this; },
      single: async () => ({ data: { id: 'actor', role, status: 'active', credits: 0, nickname: 'S', email: 's@example.test' }, error: null }) };
  } };
  return modelAdmissionRouter.createCaller({ headers: new Headers(), user: { id: 'actor', email: 's@example.test',
    app_metadata: { provider: 'email' }, user_metadata: { email_verified: true } }, isEmailVerified: true, authProvider: 'email',
  supabase: db, supabaseAuth: db, supabasePublic: {}, supabaseAdmin: db, hasSupabaseAdminPrivileges: true } as never);
}

beforeEach(() => { vi.clearAllMocks(); });

it('is admin only: a normal user cannot read, estimate, start or cancel', async () => {
  const c = caller('user');
  await expect(c.status()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(c.estimate({ modelId: MODEL })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(c.start({ modelId: MODEL, confirmUsd: '1' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(c.cancel({ runId: RUN })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(runner.startAdmission).not.toHaveBeenCalled();
});

it('estimate shows the highest possible cost, and a refusal or a blocked start in plain Chinese', async () => {
  runner.estimateAdmission.mockResolvedValueOnce({ ok: true, route: { model: 'vendor/m', endpointTag: 'vendor/fp8' },
    upperUsd: '12.5', capUsd: '12.5', maxRunUsd: '20', samples: 74, enabled: true });
  expect(await caller('admin').estimate({ modelId: MODEL })).toEqual({ ok: true, model: 'vendor/m', endpointTag: 'vendor/fp8',
    upperUsd: '12.5', capUsd: '12.5', maxRunUsd: '20', samples: 74, blocked: null });
  runner.estimateAdmission.mockResolvedValueOnce({ ok: true, route: { model: 'vendor/m', endpointTag: 'vendor/fp8' },
    upperUsd: '30', capUsd: '20', maxRunUsd: '20', samples: 74, enabled: true, reason: 'over_cap' });
  expect(await caller('admin').estimate({ modelId: MODEL })).toMatchObject({ ok: true, blocked: expect.stringContaining('超过了单次上限') });
  runner.estimateAdmission.mockResolvedValueOnce({ ok: false, reason: 'no_route' });
  expect(await caller('admin').estimate({ modelId: MODEL })).toEqual({ ok: false, reason: expect.stringContaining('线路') });
});

it('start passes the confirmed cost and the administrator, and maps a refusal to its reason', async () => {
  runner.startAdmission.mockResolvedValueOnce({ ok: true, runId: RUN });
  expect(await caller('admin').start({ modelId: MODEL, confirmUsd: '12.5' })).toEqual({ ok: true, runId: RUN });
  expect(runner.startAdmission).toHaveBeenCalledWith(expect.anything(), { modelId: MODEL, confirmUsd: '12.5', actorId: 'actor' });
  runner.startAdmission.mockResolvedValueOnce({ ok: false, reason: 'busy' });
  expect(await caller('admin').start({ modelId: MODEL, confirmUsd: '12.5' })).toEqual({ ok: false, reason: expect.stringContaining('已经有一个模型') });
  await expect(caller('admin').start({ modelId: 'not-a-uuid', confirmUsd: '1' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
});

it('a failed read is a plain retry message, never the internal error', async () => {
  status.admissionStatus.mockRejectedValueOnce(new Error('MODEL_ADMISSION_STATUS_UNAVAILABLE'));
  await expect(caller('admin').status()).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE', message: '暂时读不到准入状态，请稍后重试' });
  runner.cancelAdmission.mockResolvedValueOnce(true);
  expect(await caller('admin').cancel({ runId: RUN })).toEqual({ ok: true });
});
