/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { TRPCError } from '@trpc/server';
import { readAdmissionConfiguration } from '../turn/admission/admissionConfiguration';
import { admitModel, type ModelRow } from '../turn/admission/moduleModelAdmission';

/*
 * BILL-ACTUAL PR-4 (Owner 2026-12-08, "新模型启用即可用"): the model page shows, for every enabled model, whether a conversation
 * can use it and, when not, the plain reason (admission/moduleModelAdmission.ts admitModel 'any': an allowed priced route, valid
 * reasoning, one smallest call under U_fast). Enabling a model runs the same check and is refused with that reason. Replaces the
 * MODEL-ADMIT measurement (#2112, closed): no sampling, no profile, no cost.
 */
export type ModelAdmissionStatus = { available: boolean; reason: string | null };

type StatusRow = { id: string; model_id: string; is_active?: unknown; max_tokens?: unknown; config?: unknown; updated_at?: string | null };

/** The verdict of each enabled model (a disabled one has none). An unreadable configuration shows no verdict rather than failing
 * the page; a model whose check fails shows it as unavailable. */
export async function modelAdmissionStatuses(admin: SupabaseClient, rows: readonly StatusRow[])
  : Promise<Record<string, ModelAdmissionStatus>> {
  const configuration = await readAdmissionConfiguration(admin);
  if (configuration.error) return {};
  const active = rows.filter(row => String(row.is_active) === 'true');
  const verdicts = await Promise.all(active.map(async row => {
    try { return await admitModel(admin, configuration, row as ModelRow, 'any'); }
    catch { return { ok: false as const, reason: 'price_unavailable' as const, text: '检查这个模型时出错，请稍后刷新再看。' }; }
  }));
  return Object.fromEntries(active.map((row, index) => {
    const verdict = verdicts[index]!;
    return [row.id, { available: verdict.ok, reason: verdict.ok ? null : verdict.text }];
  }));
}

/** Enabling a disabled model: refused, with the reason, unless a conversation could use it. A model already enabled is not checked
 * again, so its other fields stay editable (and it can always be disabled). */
export async function assertModelCanBeEnabled(admin: SupabaseClient, id: string, next: { modelId?: string }) {
  const current = await admin.from('ai_models').select('id,model_id,is_active,max_tokens,config,updated_at').eq('id', id).maybeSingle();
  if (current.error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: '读取模型失败，请稍后再试' });
  if (!current.data || String(current.data.is_active) === 'true') return;
  const configuration = await readAdmissionConfiguration(admin);
  if (configuration.error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: '读取对话准入设置失败，请稍后再试' });
  const probe = { ...current.data, model_id: next.modelId ?? current.data.model_id, is_active: 'true' } as ModelRow;
  const verdict = await admitModel(admin, configuration, probe, 'any');
  if (!verdict.ok) throw new TRPCError({ code: 'BAD_REQUEST', message: `不能启用这个模型：${verdict.text}` });
}
