/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

// The verdict itself is admitModel's (moduleModelAdmission.test.ts); here only what the model page and enabling do with it.
const mocks = vi.hoisted(() => ({ admit: vi.fn(), configuration: vi.fn() }));
vi.mock('../turn/admission/moduleModelAdmission', () => ({ admitModel: mocks.admit }));
vi.mock('../turn/admission/admissionConfiguration', () => ({ readAdmissionConfiguration: mocks.configuration }));
import { assertModelCanBeEnabled, modelAdmissionStatuses } from './modelAdmissionStatus';

const QWEN = '这个模型在 OpenRouter 上只有 阿里云 线路，当前账号只能走 Google AI Studio、Anthropic、OpenAI 的线路。';
const rows: Record<string, Record<string, unknown>> = {
  qwen: { id: 'qwen', model_id: 'qwen/qwen3.8-max', is_active: 'false', max_tokens: 4096, config: {}, updated_at: 'v1' },
  luna: { id: 'luna', model_id: 'openai/gpt-6-luna', is_active: 'false', max_tokens: 4096, config: {}, updated_at: 'v1' },
  sonnet: { id: 'sonnet', model_id: 'anthropic/claude-sonnet-5.5', is_active: 'true', max_tokens: 4096, config: {}, updated_at: 'v1' },
};
const admin = { from: () => {
  let id = '';
  const q = { select: () => q, eq: (_: string, value: string) => { id = value; return q; },
    maybeSingle: async () => ({ data: rows[id] ?? null, error: null }) };
  return q;
} } as unknown as SupabaseClient;

beforeEach(() => {
  mocks.admit.mockReset();
  mocks.configuration.mockReset().mockResolvedValue({ data: [], error: null });
  mocks.admit.mockImplementation(async (_a: unknown, _c: unknown, row: { model_id: string }) => row.model_id.startsWith('qwen/')
    ? { ok: false, reason: 'no_route', text: QWEN } : { ok: true });
});

describe('BILL-ACTUAL PR-4: the model page and enabling a model', () => {
  it('refuses to enable a model a conversation could not use, with the plain reason, and checks it as enabled', async () => {
    await expect(assertModelCanBeEnabled(admin, 'qwen', {})).rejects.toMatchObject({ code: 'BAD_REQUEST', message: `不能启用这个模型：${QWEN}` });
    expect(mocks.admit).toHaveBeenCalledWith(admin, { data: [], error: null }, expect.objectContaining({ id: 'qwen', is_active: 'true' }), 'any');
  });
  it('lets a usable model be enabled, and checks the model id the same save sets', async () => {
    await expect(assertModelCanBeEnabled(admin, 'luna', {})).resolves.toBeUndefined();
    await expect(assertModelCanBeEnabled(admin, 'luna', { modelId: 'qwen/qwen3.8-max' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
  it('does not check again a model already enabled (its other fields stay editable)', async () => {
    await expect(assertModelCanBeEnabled(admin, 'sonnet', {})).resolves.toBeUndefined();
    expect(mocks.admit).not.toHaveBeenCalled();
  });
  it('refuses to enable while the admission settings cannot be read', async () => {
    mocks.configuration.mockResolvedValue({ data: null, error: { code: '500' } });
    await expect(assertModelCanBeEnabled(admin, 'luna', {})).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
  });
  it('shows a verdict for every enabled model and none for a disabled one', async () => {
    const list = [rows.sonnet!, { ...rows.qwen!, is_active: 'true' }, rows.luna!] as never[];
    await expect(modelAdmissionStatuses(admin, list)).resolves.toEqual({
      sonnet: { available: true, reason: null }, qwen: { available: false, reason: QWEN } });
  });
  it('shows a failed check as unavailable, and no verdict when the settings cannot be read', async () => {
    mocks.admit.mockRejectedValue(new Error('boom'));
    await expect(modelAdmissionStatuses(admin, [rows.sonnet!] as never[])).resolves.toEqual({
      sonnet: { available: false, reason: '检查这个模型时出错，请稍后刷新再看。' } });
    mocks.configuration.mockResolvedValue({ data: null, error: { code: '500' } });
    await expect(modelAdmissionStatuses(admin, [rows.sonnet!] as never[])).resolves.toEqual({});
  });
});
