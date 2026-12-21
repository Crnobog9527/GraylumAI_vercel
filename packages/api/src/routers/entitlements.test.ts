/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { adminRouter } from './admin';
import { settingsRouter } from './settings';
import { userRouter } from './user';
import { actorId, fixture, planIds } from '../services/__tests__/entitlementsFixture';

const createPlanInput = { name: 'Test plan', monthlyPrice: 100, yearlyPrice: 1000, monthlyCredits: 100, yearlyCredits: 1200 };

describe('ENTITLEMENTS APIs with real tRPC authentication middleware', () => {
  it('reads only the authenticated actor; never returns subscription, payment, or plan identifiers', async () => {
    const f = fixture();
    const result = await userRouter.createCaller(f.context).getEntitlements();
    expect(result.level).toBe('pro');
    expect(JSON.stringify(result)).not.toContain(actorId);
    expect(JSON.stringify(result)).not.toContain(planIds.pro);
    expect(f.reads.filter(read => read.column === 'user_id').every(read => read.value === actorId)).toBe(true);
    expect(f.writes).toEqual([]);
  });
  it('rejects forged identity or entitlement input', async () => {
    const f = fixture();
    // @ts-expect-error Deliberately adversarial client input.
    await expect(userRouter.createCaller(f.context).getEntitlements({ userId: 'other', level: 'gold' }))
      .rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.reads.filter(read => read.table === 'membership_plans')).toEqual([]);
  });
  it.each(['anonymous', 'unverified', 'deleted', 'banned', 'disabled', 'no-service-role'])
  ('rejects %s before returning entitlements', async mode => {
    const f = fixture();
    if (mode === 'anonymous') f.context.user = null;
    if (mode === 'unverified') f.context.isEmailVerified = false;
    if (mode === 'no-service-role') f.context.hasSupabaseAdminPrivileges = false;
    if (['deleted', 'banned', 'disabled'].includes(mode)) f.rows.profiles![0]!.status = mode;
    await expect(userRouter.createCaller(f.context).getEntitlements()).rejects.toBeDefined();
    expect(f.writes).toEqual([]);
  });
  it.each([{ monthlyPrice: 7900 }, { yearlyPrice: 70000 }])('admin cannot change a membership price (%o): prices change by migration', async price => {
    const f = fixture(); f.rows.profiles![0]!.role = 'admin';
    await expect(adminRouter.createCaller(f.context).updateMembershipPlan({ id: planIds.pro, ...price }))
      .rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('改价走迁移') });
    expect(f.writes).toEqual([]);
  });
  it.each(['free', 'pro', 'gold'] as const)('admin creates %s with D4 defaults', async level => {
    const f = fixture(); f.rows.profiles![0]!.role = 'admin';
    f.rows.membership_plans = f.rows.membership_plans!.filter(row => row.level !== level);
    const result = await adminRouter.createCaller(f.context).createMembershipPlan({ ...createPlanInput, level });
    expect(result).toMatchObject({
      allow_fusion_review: level !== 'free', allow_fusion_compare: level !== 'free',
      library_storage_bytes: { free: 50_000_000, pro: 500_000_000, gold: 2_000_000_000 }[level],
      positioning_profile_limit: { free: 1, pro: 3, gold: 6 }[level],
    });
  });
  it('allows a single admin entitlement change, preserves unrelated fields and reads it back', async () => {
    const f = fixture(); f.rows.profiles![0]!.role = 'admin';
    const before = { ...f.rows.membership_plans![1]! };
    const result = await adminRouter.createCaller(f.context).updateMembershipPlan({ id: planIds.pro, allowFusionReview: false });
    expect(result).toEqual({ ...before, allow_fusion_review: false, updated_at: expect.any(String) });
    expect(await userRouter.createCaller(f.context).getEntitlements())
      .toMatchObject({ allowFusionReview: false, allowFusionCompare: true, libraryStorageBytes: 500_000_000 });
  });
  it('persists a validated positioning profile cap through the admin entitlement API', async () => {
    const f = fixture(); f.rows.profiles![0]!.role = 'admin';
    await expect(adminRouter.createCaller(f.context).updateMembershipPlan({
      id: planIds.pro, positioningProfileLimit: 5,
    })).resolves.toMatchObject({ positioning_profile_limit: 5 });
    await expect(adminRouter.createCaller(f.context).updateMembershipPlan({
      id: planIds.pro, positioningProfileLimit: 0,
    })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.rows.membership_plans![1]!.positioning_profile_limit).toBe(5);
  });
  it('saves the combined admin editor entitlements and rejects out-of-range caps', async () => {
    const f = fixture(); f.rows.profiles![0]!.role = 'admin';
    const caller = adminRouter.createCaller(f.context);
    const input = { id: planIds.pro, allowFusionReview: false, allowFusionCompare: true,
      libraryStorageBytes: 123, positioningProfileLimit: 1000, allowExport: 'true' as const,
      allowBatchExport: 'false' as const };
    await expect(caller.updateMembershipPlan(input)).resolves.toMatchObject({
      positioning_profile_limit: 1000, allow_fusion_review: false, allow_fusion_compare: true,
      library_storage_bytes: 123, allow_export: 'true', allow_batch_export: 'false',
    });
    for (const positioningProfileLimit of [0, 1001, 1.5]) {
      await expect(caller.updateMembershipPlan({ ...input, positioningProfileLimit }))
        .rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
  });
  it('requires explicit entitlements on actual tier change; same-tier legacy edits stay compatible', async () => {
    const f = fixture(); f.rows.profiles![0]!.role = 'admin';
    const caller = adminRouter.createCaller(f.context);
    await expect(caller.updateMembershipPlan({ id: planIds.pro, level: 'gold' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.writes).toEqual([]);
    await expect(caller.updateMembershipPlan({ id: planIds.pro, level: 'gold',
      allowFusionReview: true, allowFusionCompare: true, libraryStorageBytes: 2_000_000_000 }))
      .rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.writes).toEqual([]);
    await expect(caller.updateMembershipPlan({ id: planIds.pro, level: 'pro', name: 'New name' }))
      .resolves.toMatchObject({ name: 'New name', library_storage_bytes: 500_000_000 });
    f.rows.membership_plans = f.rows.membership_plans!.filter(row => row.level !== 'gold');
    await expect(caller.updateMembershipPlan({ id: planIds.pro, level: 'gold',
      allowFusionReview: true, allowFusionCompare: false, libraryStorageBytes: 100, positioningProfileLimit: 6 }))
      .resolves.toMatchObject({ level: 'gold', allow_fusion_compare: false, library_storage_bytes: 100,
        positioning_profile_limit: 6 });
  });
  it.each(['create', 'move'] as const)('reports a clear conflict for duplicate tier %s', async action => {
    const f = fixture(); f.rows.profiles![0]!.role = 'admin';
    const caller = adminRouter.createCaller(f.context);
    const result = action === 'create'
      ? caller.createMembershipPlan({ ...createPlanInput, level: 'pro' })
      : caller.updateMembershipPlan({ id: planIds.pro, level: 'gold',
        allowFusionReview: true, allowFusionCompare: true, libraryStorageBytes: 2_000_000_000,
        positioningProfileLimit: 6 });
    await expect(result).rejects.toMatchObject({ code: 'CONFLICT', message: '该会员等级已存在方案，请编辑现有方案。' });
    expect(f.writes).toEqual([]);
  });
  it('rejects deleting the only plan, and allows renaming and taking it off sale', async () => {
    const f = fixture(); f.rows.profiles![0]!.role = 'admin';
    const caller = adminRouter.createCaller(f.context);
    await expect(caller.deleteMembershipPlan({ id: planIds.pro })).rejects.toMatchObject({
      code: 'BAD_REQUEST', message: '每个等级必须保留唯一的会员方案，请改用下架。',
    });
    expect(f.writes).toEqual([]);
    await expect(caller.updateMembershipPlan({ id: planIds.pro, name: 'Renamed', isActive: 'false' }))
      .resolves.toMatchObject({ id: planIds.pro, name: 'Renamed', is_active: 'false' });
    expect(await userRouter.createCaller(f.context).getEntitlements())
      .toMatchObject({ level: 'pro', allowFusionReview: true, allowFusionCompare: true });
  });
  it('rejects a concurrent tier change instead of restoring a tier without explicit entitlements', async () => {
    const f = fixture(); f.rows.profiles![0]!.role = 'admin';
    const originalFrom = f.client.from.bind(f.client);
    let reads = 0;
    f.client.from = ((table: string) => {
      if (table === 'membership_plans' && ++reads === 2) f.rows.membership_plans![1]!.level = 'gold';
      return originalFrom(table);
    }) as typeof f.client.from;
    await expect(adminRouter.createCaller(f.context).updateMembershipPlan({ id: planIds.pro, level: 'pro', name: 'stale' }))
      .rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
    expect(f.rows.membership_plans![1]).toMatchObject({ level: 'gold', name: 'pro' });
  });
  it('rejects string permissions and accepts explicit false and zero', async () => {
    const f = fixture(); f.rows.profiles![0]!.role = 'admin';
    const caller = adminRouter.createCaller(f.context);
    // @ts-expect-error Malicious client cannot use truthy text to enable permission.
    await expect(caller.updateMembershipPlan({ id: planIds.pro, allowFusionReview: 'false' }))
      .rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.writes).toEqual([]);
    await expect(caller.updateMembershipPlan({ id: planIds.pro, allowFusionReview: false, libraryStorageBytes: 0 }))
      .resolves.toMatchObject({ allow_fusion_review: false, library_storage_bytes: 0 });
  });
  it.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN])('rejects unsafe bytes %s before mutation', async bytes => {
    const f = fixture(); f.rows.profiles![0]!.role = 'admin';
    await expect(adminRouter.createCaller(f.context).updateMembershipPlan({ id: planIds.pro, libraryStorageBytes: bytes }))
      .rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.writes).toEqual([]);
  });
  it.each(['user', 'anonymous'] as const)('denies %s direct management API access', async role => {
    const f = fixture(); if (role === 'anonymous') f.context.user = null;
    const caller = adminRouter.createCaller(f.context);
    await expect(caller.createMembershipPlan(createPlanInput)).rejects.toBeDefined();
    await expect(caller.deleteMembershipPlan({ id: planIds.pro })).rejects.toBeDefined();
    await expect(caller.updateMembershipPlan({ id: planIds.pro, allowFusionCompare: true })).rejects.toBeDefined();
    await expect(settingsRouter.createCaller(f.context).updateSystemSettings({ key: 'fusion_compare_max_models', value: 8 }))
      .rejects.toBeDefined();
    expect(f.writes).toEqual([]);
  });
  it.each(['single', 'bulk'] as const)('validates D3 in %s writes and preserves setting on rejection', async mode => {
    const f = fixture(); f.rows.profiles![0]!.role = 'admin';
    const caller = settingsRouter.createCaller(f.context);
    const save = (value: unknown) => {
      const input = { key: 'fusion_compare_max_models', value };
      return mode === 'single' ? caller.updateSystemSettings(input) : caller.updateSystemSettingsBulk([input]);
    };
    for (const value of [2, 4, 8]) {
      await save(value);
      expect((await userRouter.createCaller(f.context).getEntitlements()).fusionCompareMaxModels).toBe(value);
    }
    const writes = f.writes.length;
    for (const value of [1, 9, 2.5, '4', null, {}, [], true]) {
      await expect(save(value)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
    expect(f.writes.length).toBe(writes);
    expect(f.rows.system_settings![0]!.value).toBe(8);
  });
  it.each(['single', 'bulk'] as const)('cannot turn on paid avatar generation via %s writes', async mode => {
    const f = fixture(); f.rows.profiles![0]!.role = 'admin';
    const caller = settingsRouter.createCaller(f.context);
    const save = (value: unknown) => {
      const input = { key: 'avatar_video_enabled', value };
      return mode === 'single' ? caller.updateSystemSettings(input) : caller.updateSystemSettingsBulk([input]);
    };
    const writes = f.writes.length;
    for (const value of [true, 'true', 'false', 1, 0, null, {}]) await expect(save(value)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.writes.length).toBe(writes);
    await save(false);
    expect(f.writes.length).toBeGreaterThan(writes);
  });
  it.each(['single', 'bulk'] as const)('validates avatar generation limits in %s writes', async mode => {
    const f = fixture();
    const caller = settingsRouter.createCaller(f.context);
    const save = (value: unknown) => {
      const input = { key: 'avatar_video_daily_limit', value };
      return mode === 'single' ? caller.updateSystemSettings(input) : caller.updateSystemSettingsBulk([input]);
    };
    await expect(save(10)).rejects.toBeDefined();
    f.rows.profiles![0]!.role = 'admin';
    for (const value of [-1, 0.5, '1', null, {}, true, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(save(value)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
    expect(f.writes).toEqual([]);
    await save(0);
    await save(10);
    expect(f.rows.system_settings).toContainEqual(expect.objectContaining({ key: 'avatar_video_daily_limit', value: 10 }));
  });
  // VOICE-2 PR-4: the 文风 2.0 switch is a plain boolean; anything else would read as "on" and is refused before any write.
  it.each(['single', 'bulk'] as const)('the voice_examples switch takes only true or false in %s writes', async mode => {
    const f = fixture(); f.rows.profiles![0]!.role = 'admin';
    const caller = settingsRouter.createCaller(f.context);
    const save = (value: unknown) => {
      const input = { key: 'voice_examples', value };
      return mode === 'single' ? caller.updateSystemSettings(input) : caller.updateSystemSettingsBulk([input]);
    };
    const writes = f.writes.length;
    for (const value of ['false', 0, null, {}, 'off']) await expect(save(value)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.writes.length).toBe(writes);
    await save(false);
    expect(f.writes.length).toBeGreaterThan(writes);
  });
  it.each(['single', 'bulk'] as const)('refuses D3 below the compare minimum or default tick count in %s writes (Owner 2026-10-03)', async mode => {
    const f = fixture(); f.rows.profiles![0]!.role = 'admin';
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    f.rows.system_settings!.push({ key: 'fusion_settings', value: { version: 1,
      compare: { enabled: false, minModels: 3, defaultModelIds: [id(1), id(2), id(3)], allowedModelIds: [id(1), id(2), id(3)] } } });
    const caller = settingsRouter.createCaller(f.context);
    const save = (value: unknown) => {
      const input = { key: 'fusion_compare_max_models', value };
      return mode === 'single' ? caller.updateSystemSettings(input) : caller.updateSystemSettingsBulk([input]);
    };
    const writes = f.writes.length;
    await expect(save(2)).rejects.toBeDefined();
    expect(f.writes.length).toBe(writes);
    expect(f.rows.system_settings![0]!.value).toBe(4);
    await save(3); // equal to the minimum and to the tick count is allowed
    expect(f.rows.system_settings![0]!.value).toBe(3);
  });
  it('still changes D3 when the stored Fusion settings row is unreadable (D3 must stay repairable)', async () => {
    const f = fixture(); f.rows.profiles![0]!.role = 'admin';
    f.rows.system_settings!.push({ key: 'fusion_settings', value: '{not json' });
    await settingsRouter.createCaller(f.context).updateSystemSettings({ key: 'fusion_compare_max_models', value: 2 });
    expect(f.rows.system_settings![0]!.value).toBe(2);
  });
  it('sanitizes management read/write failures', async () => {
    const f = fixture(); f.rows.profiles![0]!.role = 'admin'; f.failures.add('membership_plans');
    await expect(adminRouter.createCaller(f.context).updateMembershipPlan({ id: planIds.pro, allowFusionReview: true }))
      .rejects.toMatchObject({ message: '更新会员方案失败，请稍后重试' });
  });
});
