/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { adminProcedure } from '../trpc';
import { recordAdminActivity } from '../services/adminUserAccess';
import { swallow } from '../lib/swallow';
import { OVERDRAFT_DEFAULT, OVERDRAFT_KEY, OVERDRAFT_MAX, overdraftCreditsSchema, parseOverdraft }
  from '../services/turn/settings/overdraftSetting';
import { createAdminOperationError, systemSettingsTable } from './adminShared';
import { assertSettingsWriter } from './settings';

/*
 * BILL-ACTUAL (Owner 2026-12-09: "你直接把它加在我的管理后台，让我们随时调整"): the admin card «每轮最多透支积分（Graylum 承担）».
 * It shows the saved value (or the 10 a turn uses when none is saved) and saves a whole number from 0 to 100. Only an active,
 * non-deleted admin may save (assertSettingsWriter, as every system setting); each save is audited with the value before it.
 * A save reaches only turns opened after it: each turn freezes the value it opened with (policy.overdraftCredits).
 */
export const overdraftInput = z.object({ overdraftCredits: overdraftCreditsSchema }).strict();

async function readStored(db: Parameters<typeof systemSettingsTable>[0]) {
  const { data, error } = await systemSettingsTable(db).select('value').eq('key', OVERDRAFT_KEY).maybeSingle();
  if (error) throw createAdminOperationError('读取透支额度', error);
  if (!data) return { overdraftCredits: OVERDRAFT_DEFAULT, source: 'default' as const };
  const value = parseOverdraft((data as { value: unknown }).value);
  return value === null ? { overdraftCredits: OVERDRAFT_DEFAULT, source: 'invalid' as const }
    : { overdraftCredits: value, source: 'configured' as const };
}

export const adminOverdraftProcedures = {
  getOverdraftCredits: adminProcedure.query(async ({ ctx }) => ({
    ...await readStored(ctx.supabase), defaultCredits: OVERDRAFT_DEFAULT, maxCredits: OVERDRAFT_MAX,
  })),

  updateOverdraftCredits: adminProcedure.input(overdraftInput).mutation(async ({ ctx, input }) => {
    await assertSettingsWriter(ctx.supabase, ctx.profileId);
    // The audit's "from": an unreadable value before the save does not stop the save.
    const before = await swallow('admin_overdraft_before_read_failed', readStored(ctx.supabase), null, { category: 'api' });
    const { error } = await systemSettingsTable(ctx.supabase)
      .upsert({ key: OVERDRAFT_KEY, value: input.overdraftCredits }, { onConflict: 'key' });
    if (error) {
      if (error.code === '42501') throw new TRPCError({ code: 'FORBIDDEN', message: '当前账号无权修改系统设置' });
      throw createAdminOperationError('保存透支额度', error);
    }
    const auditRecorded = await recordAdminActivity(ctx.supabase, {
      user_id: ctx.profileId, admin_id: ctx.profileId, action_type: 'billing_overdraft_credits',
      action: `每轮最多透支积分：${input.overdraftCredits}`,
      details: { from: before, to: input.overdraftCredits },
    });
    return { ok: true as const, overdraftCredits: input.overdraftCredits, auditRecorded };
  }),
};
