/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ member: vi.fn() }));
vi.mock('../services/membershipEntitlements', async original => ({ ...await original<object>(), readPositioningProfileEntitlement: mocks.member }));
import { appRouter } from '../root';
import { logger } from '../lib/logger';
import { GROWTH_ERRORS } from '../shared/growth/contract';
import { positionsOn, workVersionsOn, scheduleDraftsOn, scheduleSimulationOn, planChangesOn,
  dayTasksOn, reviewOn } from '../services/firstLoopAccess';
import { growthRouter } from './growth';

const id = (n: number) => `41000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const summary = { contractVersion: 1, businessId: id(2), asOf: '2026-12-26T00:00:00.123456+00:00', today: '2026-12-26', stage: null, goals: [], slots: [], days: [],
  daysFrom: '2026-12-01', undated: [], waiting: [], connections: [], publications: [], tries: [], lessons: [] };
type Reply = { data: unknown; error: { message: string; code?: string } | null };

function fixture(options: { listed?: boolean; intake?: boolean; admin?: boolean; signedIn?: boolean; reply?: Reply;
  position?: unknown; current?: string | null; usable?: string[] } = {}) {
  const calls: { client: string; name: string; args: unknown }[] = [];
  const client = (name: string) => ({
    rpc: async (fn: string, args: unknown) => {
      calls.push({ client: name, name: fn, args });
      if (fn === 'growth_position_preview' && 'position' in options) return { data: options.position, error: null };
      const current = options.current === undefined ? id(20) : options.current;
      if (fn === 'opc_businesses_list') return { data: [{ businessId: id(2), name: 'b', archivedAt: null, isArchived: false, createdAt: 'x', drafts: [],
        currentSourceVersionId: current }], error: null };
      if (fn === 'opc_workspace_sources') return { data: options.usable ?? [id(20)], error: null };
      return options.reply ?? { data: summary, error: null };
    },
    from: (table: string) => {
      const row = table === 'system_settings' ? { value: { version: 1, enabled: true, userIds: options.listed === false ? [id(9)] : [id(1)] } }
        : { id: id(1), role: 'user', status: 'active', credits: 0, nickname: 'n' };
      let closed = false;
      const query = { select: () => query, eq: (field: string, key: string) => {
        closed = field === 'key' && key === 'workspace_platform_intake' && options.intake === false;
        return query;
      }, maybeSingle: async () => ({ data: closed ? null : row, error: null }), single: async () => ({ data: row, error: null }) };
      return query;
    },
  });
  const user = client('user');
  const caller = growthRouter.createCaller({ headers: new Headers(),
    user: options.signedIn === false ? null : { id: id(1), app_metadata: { provider: 'email' }, user_metadata: { email_verified: true } },
    isEmailVerified: true, authProvider: 'email', supabase: user, supabaseAuth: user, supabasePublic: {},
    supabaseAdmin: client('admin'), hasSupabaseAdminPrivileges: options.admin ?? true } as never);
  return { caller, growthCalls: () => calls.filter(call => /^(growth_|stage_history_|stage_transition_)/.test(call.name)) };
}
const write = { requestId: id(50), businessId: id(2) };
const take = { ...write, slotId: id(3), workItemId: id(4), expectedRevision: 0 };

const accept = (positioningVersionId: string | null, businessId = id(2)) => ({ requestId: id(50), businessId,
  stage: { number: 1, startsOn: '2026-12-26', timeZone: 'Asia/Shanghai', expectedRevision: 0 },
  goals: [{ platform: 'x' as const, weeks: [1, 1, 1, 1], expectedVersion: 0, source: 'suggested' as const, positioningVersionId }] });
beforeEach(() => { mocks.member.mockReset().mockResolvedValue({ level: 'pro' }); });

const staging = {
  VERCEL: '1', VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_REF: 'staging',
  VERCEL_PROJECT_PRODUCTION_URL: 'auth-staging.graylum.com', NEXT_PUBLIC_APP_URL: 'https://auth-staging.graylum.com',
  VERCEL_GIT_REPO_OWNER: 'Crnobog9527', VERCEL_GIT_REPO_SLUG: 'GraylumAI_vercel',
  VERCEL_PROJECT_ID: 'prj_N9BO48YSAYBQ5Nrvzd3WA9wrQEpC', V3_RUNTIME_STAGING_PROJECT_ID: 'prj_N9BO48YSAYBQ5Nrvzd3WA9wrQEpC',
  V3_RUNTIME_STAGING_DATABASE_HOST: 'gvcpmcunmfrbxuwimxfa.supabase.co',
  NEXT_PUBLIC_SUPABASE_URL: 'https://gvcpmcunmfrbxuwimxfa.supabase.co',
  WORKSPACE_PLATFORM_POSITION: '1',
};
function onStaging() {
  for (const [key, value] of Object.entries(staging)) vi.stubEnv(key, value);
}

const gates = { WORKSPACE_PLATFORM_POSITION: positionsOn, WORKSPACE_WORK_VERSIONS: workVersionsOn,
  WORKSPACE_SCHEDULE_DRAFTS: scheduleDraftsOn, WORKSPACE_SCHEDULE_SIMULATION: scheduleSimulationOn,
  WORKSPACE_PLAN_CHANGES: planChangesOn, WORKSPACE_DAY_TASKS: dayTasksOn, review: reviewOn };
const flags = Object.keys(gates).filter(key => key !== 'review');
function enabled(changes: Record<string, string | undefined>) {
  const env = { ...staging, ...Object.fromEntries(flags.map(key => [key, '1'])), ...changes };
  return Object.entries(gates).filter(([, check]) => check(env)).map(([key]) => key);
}
it('opens all seven capabilities on the designated deployment', () => {
  expect(enabled({})).toEqual(Object.keys(gates));
});
it.each([
  { VERCEL_ENV: 'preview' }, { VERCEL_ENV: 'custom' }, { VERCEL_ENV: undefined },
  { VERCEL_PROJECT_ID: 'other' }, { VERCEL_GIT_REPO_OWNER: 'other' }, { VERCEL_GIT_REPO_SLUG: 'other' },
  { VERCEL_GIT_COMMIT_REF: 'main' }, { VERCEL_PROJECT_PRODUCTION_URL: 'other.example' },
  { NEXT_PUBLIC_SUPABASE_URL: 'https://other.supabase.co' },
  { V3_RUNTIME_STAGING_DATABASE_HOST: 'other.supabase.co', NEXT_PUBLIC_SUPABASE_URL: 'https://other.supabase.co' },
  { NEXT_PUBLIC_APP_URL: staging.NEXT_PUBLIC_APP_URL + '/' }, { NEXT_PUBLIC_APP_URL: 'https://other.example' },
  { V3_RUNTIME_PRODUCTION_PROJECT_ID: 'other' }, { V3_RUNTIME_PRODUCTION_DATABASE_HOST: 'other.supabase.co' },
  { VERCEL: '', NODE_ENV: 'development', SIM_KEEP_COMPILED: '1', SIM_ORIGIN: 'http://127.0.0.1:3000',
    NEXT_PUBLIC_APP_URL: 'http://127.0.0.1:3000', V3_RUNTIME_STAGING_DATABASE_HOST: '', V3_RUNTIME_STAGING_PROJECT_ID: '' },
])('denies all capabilities for %j', changes => {
  expect(enabled(changes)).toEqual([]);
});
it.each(flags)('only closes %s and its dependents when absent or disabled', flag => {
  const expected = flag === 'WORKSPACE_PLATFORM_POSITION' ? [] : Object.keys(gates).filter(key =>
    key !== flag && !(flag === 'WORKSPACE_SCHEDULE_DRAFTS' && key === 'WORKSPACE_SCHEDULE_SIMULATION'));
  for (const value of [undefined, '0']) expect(enabled({ [flag]: value })).toEqual(expected);
});

describe('growth router', () => {
  it('only attests a listed staging user on the bound host and keeps existing slots writable after intake closes', async () => {
    const input = { ...write, previewHash: 'a'.repeat(64), change: { action: 'enable' as const } };
    const record = { requestId: write.requestId, brandId: id(20), applied: 1, currentCount: 1, previousCount: 0 };
    try {
      onStaging();
      const f = fixture({ reply: { data: record, error: null } });
      await expect(f.caller.positionConfirm({ ...input, simulationActor: id(1) } as never)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      for (const blocked of [fixture({ listed: false }), fixture({ intake: false }), fixture({ signedIn: false })]) {
        await expect(blocked.caller.positionConfirm(input)).rejects.toThrow();
        expect(blocked.growthCalls()).toEqual([]);
      }
      await expect(f.caller.positionConfirm(input)).resolves.toEqual(record);
      expect(f.growthCalls()).toMatchObject([{ name: 'growth_position_confirm', args: { a: id(1), p: { ...input, simulationActor: id(1) } } }]);
      const closed = fixture({ intake: false });
      await closed.caller.startWork({ ...write, slotId: id(3), platform: 'youtube', bindingId: id(6), title: '手作', expectedRevision: 1 });
      expect(closed.growthCalls()[0].name).toBe('growth_start_work');
      vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'main');
      await expect(f.caller.positionConfirm(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(f.growthCalls()).toHaveLength(1);

      const goal = accept(id(20));
      const youtube = { ...goal, goals: [{ ...goal.goals[0], platform: 'youtube' as const }] };
      const old = fixture({ intake: false });
      await expect(old.caller.acceptGoals({ ...youtube, simulationActor: id(1) } as never)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await old.caller.acceptGoals(youtube);
      expect(old.growthCalls()[0].args).toEqual({ a: id(1), p: youtube });
      vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'staging');
      vi.stubEnv('WORKSPACE_PLATFORM_POSITION', '0');
      await expect(fixture({ listed: false }).caller.acceptGoals(youtube)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await old.caller.acceptGoals(youtube);
      expect(old.growthCalls()[1].args).toEqual({ a: id(1), p: { ...youtube, simulationActor: id(1) } });
      const multi = { ...goal, goals: ['instagram' as const, 'x' as const].map(platform => ({ ...goal.goals[0], platform })) };
      await old.caller.acceptGoals(multi);
      expect(old.growthCalls()[2].args).toEqual({ a: id(1), p: { ...multi, simulationActor: id(1) } });
      vi.stubEnv('V3_RUNTIME_STAGING_DATABASE_HOST', 'other.supabase.co');
      await old.caller.acceptGoals(youtube);
      expect(old.growthCalls()[3].args).toEqual({ a: id(1), p: youtube });
    } finally { vi.unstubAllEnvs(); }
  });

  it('preserves existing works and planned slots when intake closes without allowing new targets', async () => {
    try {
      for (const [key, value] of Object.entries({ NODE_ENV: 'development', WORKSPACE_PLATFORM_POSITION: '1',
        WORKSPACE_WORK_VERSIONS: '1', SIM_KEEP_COMPILED: '1', SIM_ORIGIN: 'http://127.0.0.1:3000',
        NEXT_PUBLIC_APP_URL: 'http://127.0.0.1:3000', NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:5000' })) vi.stubEnv(key, value);
      const old = fixture({ intake: false });
      await expect(old.caller.summary({ businessId: id(2) })).resolves.toMatchObject({ intakeClosed: true });
      await old.caller.startWork({ ...write, slotId: id(4), platform: 'youtube', title: '手作', expectedRevision: 1 });
      expect(old.growthCalls().map(c => c.name)).toEqual(['growth_work_summary', 'growth_start_work']);
      const data = { targetId: id(6), revision: 3, manifestRevision: 3 };
      const f = fixture({ intake: false, reply: { data, error: null } });
      const target = { ...write, workItemId: id(5), op: 'target' as const, manifestRevision: 2, platform: 'youtube' as const,
        bindingId: id(3), form: 'video' as const, goalId: id(7), targetRevision: 2, active: true };
      await expect(f.caller.changeCanvas({ ...target, targetRevision: 0 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(f.caller.changeCanvas(target)).resolves.toEqual(data);
      expect(f.growthCalls()).toHaveLength(1);
    } finally { vi.unstubAllEnvs(); }
  });

  it('keeps platform writes isolated, rejects forged approvals and permits receipt lookup after expiry', async () => {
    const record = { requestId: write.requestId, brandId: id(20), applied: 1, currentCount: 1, previousCount: 0 };
    const f = fixture({ reply: { data: record, error: null } });
    const input = { ...write, previewHash: 'a'.repeat(64), change: { action: 'enable' as const } };
    await expect(f.caller.positionConfirm(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(f.caller.positionPublish(input)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(f.caller.positionPreview({ businessId: id(2), change: { action: 'profile',
      accountId: id(3), profile: { name: 'fake', sources: {} } } } as never)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.growthCalls()).toEqual([]);
    mocks.member.mockResolvedValue({ level: 'free' });
    await expect(f.caller.positionReceipt(write)).resolves.toEqual(record);
    await expect(fixture({ signedIn: false }).caller.positionReceipt(write)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(fixture({ listed: false }).caller.positionReceipt(write)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('keeps paid report preview and finalization open after expiry and shutdown, without new account changes', async () => {
    mocks.member.mockResolvedValue({ level: 'free' });
    const change = { action: 'publish' as const, executionId: id(4), bodyHash: 'a'.repeat(64), revision: 0, include: [] };
    const view = { businessId: id(2), enabled: true, brandId: id(20), revision: 1, fields: [], accounts: [], history: [],
      goals: [], drafts: [], previewHash: 'b'.repeat(64) };
    const f = fixture({ reply: { data: view, error: null } });
    await expect(f.caller.positionPreview({ businessId: id(2), change })).resolves.toMatchObject(view);
    const record = { requestId: write.requestId, brandId: id(20), applied: 1, currentCount: 1, previousCount: 1 };
    const ready = fixture({ reply: { data: record, error: null } });
    const input = { ...write, previewHash: view.previewHash, change };
    await expect(ready.caller.positionPublish(input)).resolves.toMatchObject(record);
    await expect(ready.caller.positionPublish({ ...input, change: { ...change, include: [id(5)] } }))
      .rejects.toMatchObject({ message: 'GROWTH_OFF' });
    await expect(ready.caller.positionPreview({ businessId: id(2), change: { action: 'enable' } }))
      .rejects.toMatchObject({ message: 'GROWTH_OFF' });
    const pending = [
      { action: 'workflow' as const, draftId: id(4), roundId: id(5), expectedSteps: { s: { version: 1, reviewVersion: 0 } } },
      { action: 'review' as const, draftId: id(4), revisionId: id(6), diffHash: 'c'.repeat(64) },
    ];
    for (const change of pending) {
      await expect(f.caller.positionPreview({ businessId: id(2), change })).resolves.toMatchObject(view);
      await expect(ready.caller.positionPublish({ ...input, change })).resolves.toMatchObject(record);
      await expect(ready.caller.positionPublish({ ...input, change: { ...change, include: [id(5)] } } as never))
        .rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(fixture({ listed: false }).caller.positionPublish({ ...input, change })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    expect(ready.growthCalls()).toHaveLength(3);
  });

  it('is registered on the app router with every contract entry', () => {
    expect(Object.keys(appRouter._def.procedures).filter(name => name.startsWith('growth.')).sort()).toEqual(['growth.acceptGoals', 'growth.attachPost',
      'growth.basisDetail', 'growth.canvas', 'growth.canvasPreview', 'growth.changeCanvas', 'growth.changeWorkBasis',
      'growth.createCanvas', 'growth.dayApply', 'growth.dayReceipt', 'growth.decideReview',
      'growth.planCalendar', 'growth.planConfirm', 'growth.planPreview', 'growth.planReceipt', 'growth.platformHistory',
      'growth.positionConfirm', 'growth.positionPreview', 'growth.positionPublish', 'growth.positionReceipt',
      'growth.preparation', 'growth.publications', 'growth.recordPublication', 'growth.requestCancellation', 'growth.resolveAttempt',
      'growth.reviewResults', 'growth.saveCopy', 'growth.saveLesson', 'growth.saveSlots',
      'growth.scheduleConfirm', 'growth.schedulePreview', 'growth.scheduleRead', 'growth.scheduleReceipt', 'growth.scheduleResult', 'growth.scheduleSave', 'growth.settleTry',
      'growth.simulatePublication', 'growth.simulateScript', 'growth.simulationReceipt', 'growth.stageDetail', 'growth.stageList', 'growth.stageReceipts',
      'growth.startWork', 'growth.summary', 'growth.takeSlot', 'growth.targetAttempts', 'growth.targetReceipt', 'growth.today',
      'growth.transitionConfirm', 'growth.transitionDetail', 'growth.workCopy']);
  });
  it('reads only saved version numbers for a listed owner even after expiry', async () => {
    mocks.member.mockResolvedValue({ level: 'free' });
    const data = { contentVersion: 3, copyVersion: 4 };
    const f = fixture({ reply: { data, error: null } });
    const key = { businessId: id(2), publicationId: id(3) };
    expect(await f.caller.simulationReceipt(key)).toEqual(data);
    expect(f.growthCalls()).toEqual([{ client: 'admin', name: 'growth_simulation_receipt', args: { a: id(1), b: id(2), p_id: id(3) } }]);
    await expect(fixture({ listed: false }).caller.simulationReceipt(key)).rejects.toMatchObject({ message: 'GROWTH_OFF' });
  });
  it('is off for users who are not listed, without a service-role client and when signed out; nothing is read or written', async () => {
    for (const options of [{ listed: false }, { admin: false }]) {
      const f = fixture(options);
      await expect(f.caller.summary({ businessId: id(2) })).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'GROWTH_OFF' });
      await expect(f.caller.takeSlot(take)).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'GROWTH_OFF' });
      expect(f.growthCalls()).toEqual([]);
    }
    const out = fixture({ signedIn: false });
    await expect(out.caller.summary({ businessId: id(2) })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(out.growthCalls()).toEqual([]);
  });
  it('reads as the signed-in user, never as a user the caller names', async () => {
    const f = fixture();
    expect(await f.caller.summary({ businessId: id(2) })).toEqual(summary);
    expect(f.growthCalls()).toEqual([{ client: 'admin', name: 'growth_summary', args: { a: id(1), b: id(2), p_from: null, p_engagement: true } }]);
    await expect(f.caller.takeSlot({ ...take, actorId: id(9) } as never)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.growthCalls()).toHaveLength(1);
  });
  it('sends one write as one call with the checked input', async () => {
    const f = fixture({ reply: { data: { slotId: id(3), revision: 1, workItemId: id(4) }, error: null } });
    expect(await f.caller.takeSlot(take)).toEqual({ slotId: id(3), revision: 1, workItemId: id(4) });
    expect(f.growthCalls()).toEqual([{ client: 'admin', name: 'growth_take_slot', args: { a: id(1), p: take } }]);
  });
  it('turns every database refusal into its own stable code', async () => {
    const expected: Partial<Record<string, string>> = { GROWTH_NOT_FOUND: 'NOT_FOUND', GROWTH_OFF: 'FORBIDDEN',
      GROWTH_MEMBERSHIP_REQUIRED: 'FORBIDDEN', GROWTH_INPUT_INVALID: 'BAD_REQUEST',
      GROWTH_GOAL_INVALID: 'BAD_REQUEST', GROWTH_REASON_REQUIRED: 'BAD_REQUEST', GROWTH_TEXT_NAMES_WORK: 'BAD_REQUEST', GROWTH_UNAVAILABLE: 'INTERNAL_SERVER_ERROR' };
    for (const message of GROWTH_ERRORS) {
      await expect(fixture({ reply: { data: null, error: { message, code: 'PT409' } } }).caller.takeSlot(take))
        .rejects.toMatchObject({ code: expected[message] ?? 'CONFLICT', message });
    }
    await expect(fixture({ reply: { data: null, error: { message: 'PUBLISH_MONITOR_ACCOUNT_CLOSED', code: '42501' } } }).caller.takeSlot(take))
      .rejects.toMatchObject({ code: 'FORBIDDEN', message: 'GROWTH_OFF' });
  });
  it('lets only members start something new, and lets everyone keep the books of what already happened', async () => {
    mocks.member.mockResolvedValue({ level: 'free' });
    const f = fixture({ reply: { data: { ok: true }, error: null } });
    const refused = { code: 'FORBIDDEN', message: 'GROWTH_MEMBERSHIP_REQUIRED' };
    await expect(f.caller.acceptGoals(accept(id(20)))).rejects.toMatchObject(refused);
    await expect(f.caller.takeSlot(take)).rejects.toMatchObject(refused);
    await expect(f.caller.saveSlots({ ...write, stageId: id(5), expectedPlanRevision: 0, changes: [{ op: 'skip', slotId: id(3) }] })).rejects.toMatchObject(refused);
    await expect(f.caller.decideReview({ ...write, publicationId: id(6), expectedPublicationRevision: 1, variable: 'opening', change: 'c', metric: 'impressions',
      basis: { watchedVideo: false, comparedPosts: 0, asOf: '2026-12-26T00:00:00Z', facts: [] }, decision: 'accepted',
      target: { kind: 'slot', id: id(3), expectedRevision: 1, contentVersionId: null, copyVersionId: null }, lessonId: null })).rejects.toMatchObject(refused);
    expect(f.growthCalls()).toEqual([]);
    await f.caller.recordPublication({ ...write, source: 'job', jobId: id(7), contentVersionId: null });
    await f.caller.attachPost({ ...write, publicationId: id(6), postId: null, expectedRevision: 0, reason: 'r' });
    expect(f.growthCalls().map(call => call.name)).toEqual(['growth_record_publication', 'growth_attach_post']);
    mocks.member.mockRejectedValue(new Error('down'));
    await expect(f.caller.takeSlot(take)).rejects.toMatchObject({ message: 'GROWTH_UNAVAILABLE' });
  });
  it('accepts goals only from the current, usable positioning of that brand', async () => {
    const refused = { code: 'CONFLICT', message: 'GROWTH_POSITIONING_REQUIRED' };
    for (const [version, options] of [[null, {}], [id(19), {}], [id(20), { current: null }], [null, { current: null }], [id(20), { usable: [] }]] as const) {
      const f = fixture({ ...options, usable: 'usable' in options ? [] : undefined });
      await expect(f.caller.acceptGoals(accept(version))).rejects.toMatchObject(refused);
      expect(f.growthCalls()).toEqual([]);
    }
    const other = fixture();
    await expect(other.caller.acceptGoals(accept(id(20), id(8)))).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'GROWTH_NOT_FOUND' });
    expect(other.growthCalls()).toEqual([]);
    const f = fixture({ reply: { data: { stageId: id(5), revision: 1, goals: [] }, error: null } });
    await f.caller.acceptGoals(accept(id(20)));
    expect(f.growthCalls()).toEqual([{ client: 'admin', name: 'growth_accept_goals', args: { a: id(1), p: accept(id(20)) } }]);
  });
  it('hides unknown failures and logs neither the message nor ids', async () => {
    const log = vi.spyOn(logger, 'error').mockImplementation(() => undefined as never);
    const secret = `duplicate key ${id(4)}`;
    await expect(fixture({ reply: { data: null, error: { message: secret, code: '23505' } } }).caller.takeSlot(take))
      .rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR', message: 'GROWTH_UNAVAILABLE' });
    await expect(fixture({ reply: { data: { ...summary, contractVersion: 2 }, error: null } }).caller.summary({ businessId: id(2) }))
      .rejects.toMatchObject({ message: 'GROWTH_UNAVAILABLE' });
    expect(log.mock.calls).toEqual([['api', 'growth_call_failed', { call: 'growth_take_slot', errorCode: '23505' }],
      ['api', 'growth_call_failed', { call: 'growth_summary', errorCode: null }]]);
    log.mockRestore();
  });
});

describe('workspace copy', () => {
  const key = { businessId: id(2), workItemId: id(4) };
  const input = { ...write, ...key, expectedVersion: 0, title: 'First', description: '' };
  const receipt = { id: id(8), version: 1 };
  it('saves as the signed-in member and reads one specific snapshot', async () => {
    const f = fixture({ reply: { data: receipt, error: null } });
    expect(await f.caller.saveCopy(input)).toEqual({ ...receipt, title: 'First', description: '' });
    expect(f.growthCalls()).toEqual([{ client: 'admin', name: 'growth_save_copy', args: { a: id(1), p: input } }]);
    const data = { copy: { ...receipt, title: 'First', description: '' } };
    const g = fixture({ reply: { data, error: null } });
    expect(await g.caller.workCopy({ ...key, version: 1 })).toEqual(data);
    expect(g.growthCalls()).toEqual([{ client: 'admin', name: 'growth_work_copy', args: { a: id(1), b: id(2), w: id(4), n: 1 } }]);
  });
  it('requires the workspace and membership and refuses forged fields and invalid sizes before RPC', async () => {
    const off = fixture({ listed: false });
    await expect(off.caller.saveCopy(input)).rejects.toMatchObject({ message: 'GROWTH_OFF' });
    await expect(off.caller.workCopy(key)).rejects.toMatchObject({ message: 'GROWTH_OFF' });
    expect(off.growthCalls()).toEqual([]);
    const f = fixture();
    for (const patch of [{ title: ' ' }, { title: 'x'.repeat(161) }, { description: 'x'.repeat(5001) }, { actorId: id(3) }, { expectedVersion: -1 }]) {
      await expect(f.caller.saveCopy({ ...input, ...patch })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
    mocks.member.mockResolvedValue({ level: 'free' });
    await expect(f.caller.saveCopy(input)).rejects.toMatchObject({ message: 'GROWTH_MEMBERSHIP_REQUIRED' });
    expect(f.growthCalls()).toEqual([]);
  });
});

it('a title edit sends and returns just that change, without a history or description read', async () => {
  const receipt = { id: id(12), version: 12 };
  const f = fixture({ reply: { data: receipt, error: null } });
  const patch = { ...write, workItemId: id(4), expectedVersion: 11, title: 'New' };
  expect(await f.caller.saveCopy({ ...patch, title: ' New ' })).toEqual({ ...receipt, title: 'New' });
  expect(f.growthCalls()).toEqual([{ client: 'admin', name: 'growth_save_copy', args: { a: id(1), p: patch } }]);
  const empty = { ...write, workItemId: id(4), expectedVersion: 11 };
  await expect(f.caller.saveCopy(empty)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  const g = fixture({ reply: { data: receipt, error: null } });
  expect(await g.caller.saveCopy({ ...empty, description: '' })).toEqual({ ...receipt, description: '' });
});

describe('first loop writes', () => {
  const input = { ...write, slotId: id(3), platform: 'instagram' as const };
  const script = { ...write, slotId: id(3), workItemId: id(4) };
  const start = { ...input, title: '我的选题', expectedRevision: 1 };
  const send = { ...input, workItemId: id(4), contentVersionId: id(5), copyVersionId: id(6) };
  it('checks fresh membership and the account gate before either write', async () => {
    for (const f of [fixture({ listed: false }), fixture()]) {
      mocks.member.mockResolvedValue({ level: 'free' });
      await expect(f.caller.startWork(start)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(f.caller.simulateScript(script)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(f.caller.simulatePublication(send)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(f.growthCalls()).toEqual([]);
    }
  });
  it('allows only the authenticated actor and never accepts an unsaved payload', async () => {
    const f = fixture();
    await f.caller.startWork(start);
    await expect(f.caller.simulatePublication({ ...send, text: 'unsaved' } as typeof send)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.growthCalls()).toEqual([{ client: 'admin', name: 'growth_start_work', args: { a: id(1), p: start } }]);
  });
  it('gates listed review results on staging and preserves local access', async () => {
    const key = { businessId: id(2), publicationIds: [id(3)] };
    const f = fixture({ reply: { data: [], error: null } });
    try {
      onStaging();
      vi.stubEnv('WORKSPACE_PLATFORM_POSITION', undefined);
      expect(await f.caller.reviewResults(key)).toBeNull();
      expect(await fixture().caller.summary({ businessId: id(2) })).not.toHaveProperty('reviewAvailable');
      expect(f.growthCalls()).toEqual([]);
      vi.stubEnv('WORKSPACE_PLATFORM_POSITION', '1');
      expect(await fixture().caller.summary({ businessId: id(2) })).toMatchObject({ reviewAvailable: true });
      expect(await fixture({ reply: { data: [], error: null } }).caller.reviewResults(key)).toEqual([]);
      await expect(fixture({ listed: false }).caller.reviewResults(key)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      vi.unstubAllEnvs();
      vi.stubEnv('VERCEL', '');
      vi.stubEnv('NODE_ENV', 'development');
      vi.stubEnv('SIM_KEEP_COMPILED', '1');
      for (const host of ['SIM_ORIGIN', 'NEXT_PUBLIC_APP_URL', 'NEXT_PUBLIC_SUPABASE_URL']) vi.stubEnv(host, 'http://127.0.0.1:3600');
      for (const mode of ['PRODUCTION', 'STAGING']) {
        vi.stubEnv(`V3_RUNTIME_${mode}_PROJECT_ID`, '');
        vi.stubEnv(`V3_RUNTIME_${mode}_DATABASE_HOST`, '');
      }
      await expect(fixture({ listed: false }).caller.reviewResults(key)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(f.caller.reviewResults({ ...key, actor: id(4) } as never)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      expect(await fixture().caller.summary({ businessId: id(2) })).toMatchObject({ reviewAvailable: true });
      expect(await f.caller.reviewResults(key)).toEqual([]);
      expect(f.growthCalls()).toEqual([{ client: 'admin', name: 'growth_review_results', args: { a: id(1), b: id(2), p_ids: [id(3)] } }]);
    } finally { vi.unstubAllEnvs(); }
  });
  it('requires a verified test environment and issues only a simulated receipt', async () => {
    const f = fixture();
    try {
      vi.stubEnv('VERCEL', '1');
      vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'main');
      await expect(f.caller.simulateScript(script)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(f.caller.simulatePublication(send)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(f.growthCalls()).toEqual([]);
      vi.stubEnv('VERCEL', '');
      vi.stubEnv('NODE_ENV', 'development');
      vi.stubEnv('SIM_KEEP_COMPILED', '1');
      for (const host of ['SIM_ORIGIN', 'NEXT_PUBLIC_APP_URL', 'NEXT_PUBLIC_SUPABASE_URL']) vi.stubEnv(host, 'http://127.0.0.1:3600');
      for (const mode of ['PRODUCTION', 'STAGING']) {
        vi.stubEnv(`V3_RUNTIME_${mode}_PROJECT_ID`, '');
        vi.stubEnv(`V3_RUNTIME_${mode}_DATABASE_HOST`, '');
      }
      await expect(f.caller.simulateScript({ ...script, body: 'fake' } as typeof script)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await f.caller.simulatePublication(send);
      expect(f.growthCalls()).toEqual([{ client: 'admin', name: 'growth_simulate_publication', args: { a: id(1), p: send } }]);
      await f.caller.simulateScript(script);
      expect(f.growthCalls().at(-1)).toEqual({ client: 'admin', name: 'growth_simulate_script', args: { a: id(1), p: script } });
    } finally { vi.unstubAllEnvs(); }
  });
});

describe('read-only stage history', () => {
  const key = { businessId: id(2), stageId: id(3) };
  const stage = { id: id(3), number: 1, startsOn: '2026-12-01', endExclusive: '2026-12-29', timeZone: 'UTC',
    revision: 2, planRevision: 1, today: summary.today, ended: false };
  it('rejects anonymous, disabled and injected scope before any read', async () => {
    for (const opts of [{ signedIn: false }, { listed: false }, { admin: false }]) {
      const f = fixture(opts);
      await expect(f.caller.stageList({ businessId: id(2) })).rejects.toThrow();
      await expect(f.caller.stageDetail(key)).rejects.toThrow();
      await expect(f.caller.stageReceipts(key)).rejects.toThrow();
      expect(f.growthCalls()).toEqual([]);
    }
    const f = fixture();
    await expect(f.caller.stageReceipts(Object.assign({ actorId: id(7) }, key))).rejects.toThrow();
    expect(f.growthCalls()).toEqual([]);
  });
  it('checks the exact platform before reading its receipt and only retires a superseded position', async () => {
    mocks.member.mockResolvedValue({ level: 'free' });
    const position = { platform: 'instagram' as const, positioningVersionId: id(20), bindingId: id(8), expectedVersion: 1, expectedRevision: 2 };
    const lookup = { ...key, requestId: id(4), position };
    const goal = { id: id(5), platform: position.platform, version: 1, weeks: [1,2,3,4], source: 'revision', current: true,
      confirmedAt: summary.asOf, rates: null, positioningVersionId: id(20) };
    const data = { businessId: id(2), stage, asOf: summary.asOf, goals: [goal], receipts: [] };
    const account = { id: id(30), platform: 'instagram', name: 'a', bio: '', assignment: 'unset', directions: [], sources: {},
      mode: 'independent', active: false, reason: 'reconfirm', profileId: null, previousProfileId: null, profileSeq: 0, bindingSeq: 1,
      previousBindingId: null, bindingId: id(8), sourceId: id(32), basisId: id(20), rootId: id(20), overrides: {}, fields: [], profileHistory: [] };
    const view = { businessId: id(2), enabled: true, brandId: id(21), revision: 3, fields: [], accounts: [account], history: [],
      goals: [{ id: goal.id, platform: goal.platform, stageId: stage.id, bindingId: id(8), brandId: id(20) }], drafts: [] };
    const read = (position: unknown) => fixture({ position, reply: { data, error: null } });
    const f = read(view);
    expect(await f.caller.stageReceipts(lookup)).toEqual({ ...data, obsoleteRequestId: id(4) });
    expect(f.growthCalls()).toEqual([
      { client: 'admin', name: 'growth_position_preview', args: { a: id(1), p: { businessId: id(2), change: { action: 'read' } } } },
      { client: 'admin', name: 'stage_history_receipts', args: { a: id(1), b: id(2), sid: id(3), p_request: id(4) } },
    ]);
    const command = accept(id(20));
    const bound = { ...command, goals: [{ ...command.goals[0], platform: position.platform, bindingId: position.bindingId }] };
    await expect(f.caller.acceptGoals(bound)).rejects.toThrow('GROWTH_MEMBERSHIP_REQUIRED');
    mocks.member.mockResolvedValue({ level: 'gold' });
    await expect(f.caller.acceptGoals(bound)).rejects.toThrow('GROWTH_OFF');
    expect(f.growthCalls()).toHaveLength(2);

    const sameBrand = { ...view, brandId: id(20) };
    const enabled = { ...sameBrand, goals: [{ ...view.goals[0], bindingId: null }] };
    expect(await read(enabled).caller.stageReceipts({ ...lookup, position: { ...position, bindingId: undefined } }))
      .toEqual({ ...data, obsoleteRequestId: id(4) });
    const other = { ...account, platform: 'tiktok', bindingId: id(10) };
    const replaced = { ...sameBrand, accounts: [{ ...account, bindingId: id(9) }, other] };
    expect(await read(replaced).caller.stageReceipts(lookup)).toEqual({ ...data, obsoleteRequestId: id(4) });
    for (const snapshot of [null, { ...view, businessId: id(9) }, { ...view, enabled: false }, { ...view, goals: [] },
      { ...sameBrand, accounts: [{ ...account, reason: 'draft' }, other] }, { ...sameBrand, accounts: [other] }]) {
      expect(await read(snapshot).caller.stageReceipts(lookup)).toEqual(data);
    }
    for (const patch of [{ bindingId: id(9) }, { expectedVersion: 3 }, { expectedRevision: 1 }, { platform: 'tiktok' as const }]) {
      expect(await read(view).caller.stageReceipts({ ...lookup, position: { ...position, ...patch } })).toEqual(data);
    }
    const saved = { ...data, stage: { ...stage, revision: 3 }, receipts: [{ requestId: id(4), stageId: stage.id,
      revision: 3, goals: [{ id: goal.id, platform: goal.platform, version: 1 }] }] };
    for (const snapshot of [null, view]) {
      const received = fixture({ position: snapshot, reply: { data: saved, error: null } });
      expect(await received.caller.stageReceipts(lookup)).toEqual(saved);
    }
  });
  it('allows expired owners to read, binds the actor and checks returned scope', async () => {
    mocks.member.mockResolvedValue({ level: 'free' });
    const data = { businessId: id(2), stage, asOf: summary.asOf, goals: [], receipts: [] };
    const f = fixture({ reply: { data, error: null } });
    expect(await f.caller.stageReceipts({ ...key, requestId: id(4) })).toEqual(data);
    expect(f.growthCalls()).toEqual([{ client: 'admin', name: 'stage_history_receipts',
      args: { a: id(1), b: id(2), sid: id(3), p_request: id(4) } }]);
    await expect(f.caller.stageReceipts({ ...key, stageId: id(9) })).rejects.toThrow('GROWTH_UNAVAILABLE');
    await expect(f.caller.stageReceipts({ ...key, businessId: id(9) })).rejects.toThrow('GROWTH_UNAVAILABLE');
    const detail = { ...summary, stage, posts: [], dailyTasks: null };
    expect((await fixture({ reply: { data: detail, error: null } }).caller.stageDetail(key)).stage).toEqual(stage);
    const list = fixture({ reply: { data: { ...data, rows: [stage], nextCursor: null }, error: null } });
    expect((await list.caller.stageList({ businessId: id(2), cursor: id(6) })).rows).toEqual([stage]);
    expect(list.growthCalls()[0].args).toEqual({ a: id(1), b: id(2), p_cursor: id(6) });
  });
});

describe('platform work versions remain closed', () => {
  it('rejects ordinary reads, basis changes and cancellations before the RPC', async () => {
    const f = fixture();
    const key = { businessId: id(2), workItemId: id(4) };
    const input = { ...write, ...key, scope: 'shared' as const, confirmed: true as const, manifestRevision: 1, previewHash: 'a'.repeat(64) };
    const cancel = { ...write, ...key, publicationId: id(7), revision: 2 };
    await expect(f.caller.platformHistory({ ...key, targetId: id(5), version: 1 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(f.caller.basisDetail({ ...key, targetId: null, previewHash: input.previewHash })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const work = { businessId: key.businessId, primary: 'x' as const, forms: { x: 'article' as const }, title: '标题' };
    await expect(f.caller.canvas(key)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(f.caller.canvasPreview(work)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(f.caller.createCanvas({ work, requestId: id(5), previewHash: input.previewHash })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(f.caller.targetReceipt({ ...key, publicationId: id(5) })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(f.caller.targetAttempts({ ...key, prior: id(5) })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(f.caller.changeCanvas({ ...key, requestId: id(5), op: 'shared', manifestRevision: 1, fields: { title: '测试' },
      previewHash: input.previewHash })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(f.caller.preparation(key)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(f.caller.changeWorkBasis(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(f.caller.requestCancellation(cancel)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    for (const event of ['published', 'failed', 'unknown', 'cancelled']) {
      await expect(f.caller.requestCancellation({ ...cancel, event } as never)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
    await expect(f.caller.changeWorkBasis({ ...input, confirmed: false } as never)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.growthCalls()).toEqual([]);
  });
});

describe('stage transitions', () => {
  const key = { businessId: id(2), stageId: id(3) };
  const input = { ...key, requestId: id(4), today: '2026-12-28', startsOn: '2026-12-28', number: 2,
    timeZone: 'UTC', choices: { youtube: { mode: 'keep' as const } }, plan: null, previewHash: 'a'.repeat(64) };
  it('does not let a posted payload bypass the local switch, membership, or typed plan choices', async () => {
    const f = fixture();
    await expect(f.caller.transitionDetail(key)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(f.caller.transitionConfirm(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(f.growthCalls()).toHaveLength(0);
  });
  it('uses only the signed-in actor and rejects malformed results and unselected platforms', async () => {
    const access = await import('../services/firstLoopAccess');
    const feature = vi.spyOn(access, 'positionsOn').mockReturnValue(true);
    try {
      const data = { stageId: id(5), created: true };
      const f = fixture({ reply: { data, error: null } });
      await expect(f.caller.transitionConfirm(input)).resolves.toEqual(data);
      expect(f.growthCalls()).toEqual([{ client: 'admin', name: 'stage_transition_confirm', args: { a: id(1), p: input } }]);
      await expect(fixture().caller.transitionConfirm(input)).rejects.toMatchObject({ message: 'GROWTH_UNAVAILABLE' });
      await expect(f.caller.transitionConfirm({ ...input, actor: id(8) } as never)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(f.caller.transitionConfirm({ ...input, plan: [{ title: 'x', plannedOn: input.today, platforms: ['x'] }] }))
        .rejects.toMatchObject({ code: 'BAD_REQUEST' });
      mocks.member.mockResolvedValue({ level: 'free' });
      await expect(f.caller.transitionConfirm(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(fixture({ listed: false }).caller.transitionDetail(key)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(f.growthCalls()).toHaveLength(1);
    } finally { feature.mockRestore(); }
  });
});

it('protects the draft routes, including lookups after membership lapses', async () => {
  const query = { businessId: id(2), from: '2031-01-01', to: '2031-02-01' };
  const input = { ...write, workItemId: id(7), manifestRevision: 1, previewHash: 'b'.repeat(64), today: query.from, zone: 'UTC',
    changes: [{ targetId: id(8), token: 'a'.repeat(64), revision: 0, action: 'save' as const, adopt: false,
      schedule: { day: query.from, time: null, offset: null }, overrides: { description: null } }] };
  const view = { today: query.from, zone: 'UTC', works: [], next: null, events: [], rows: [] };
  const f = fixture({ reply: { data: view, error: null } });
  await expect(f.caller.scheduleRead(query)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(f.caller.scheduleSave(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(f.growthCalls()).toEqual([]);
  try {
    for (const [key, value] of Object.entries({ NODE_ENV: 'development', WORKSPACE_PLATFORM_POSITION: '1',
      WORKSPACE_SCHEDULE_DRAFTS: '1', SIM_KEEP_COMPILED: '1', SIM_ORIGIN: 'http://127.0.0.1:3000',
      NEXT_PUBLIC_APP_URL: 'http://127.0.0.1:3000', NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:5000' })) vi.stubEnv(key, value);
    await expect(fixture({ signedIn: false }).caller.scheduleRead(query)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(fixture({ listed: false }).caller.scheduleRead(query)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(f.caller.scheduleRead(query)).resolves.toEqual(view);
    expect(f.growthCalls()).toEqual([{ client: 'admin', name: 'growth_schedule_read', args: { a: id(1), p: query } }]);
    for (const patch of [{ actorId: id(4) }, { published: true }, { changes: [...input.changes, ...input.changes] },
      { changes: [{ ...input.changes[0], ready: true }] }]) {
      await expect(f.caller.scheduleSave({ ...input, ...patch })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
    const calendar = fixture();
    await expect(calendar.caller.summary({ businessId: query.businessId })).resolves.toMatchObject(summary);
    expect(calendar.growthCalls()).toEqual([{ client: 'admin', name: 'growth_schedule_summary',
      args: { a: id(1), b: query.businessId, p_from: null } }]);
    const recovery = { ...write, workItemId: id(7), targetId: id(8) };
    const command = { ...recovery, manifestRevision: 2, selectedId: id(10), targetRevision: 1, batch: 1,
      confirmed: true as const, schedule: { draftId: id(9), token: 'a'.repeat(64), revision: 1 } };
    await expect(f.caller.scheduleConfirm(command)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    vi.stubEnv('WORKSPACE_SCHEDULE_SIMULATION', '1');
    const ack = { publicationId: id(12) };
    const enabled = fixture({ reply: { data: ack, error: null } });
    for (const patch of [{ confirmed: false }, { kind: 'submit' }, { mediaReady: true },
      { actorId: id(9) }, { schedule: { ...command.schedule, utc: '2031-01-01T00:00:00Z' } }]) {
      await expect(enabled.caller.scheduleConfirm({ ...command, ...patch } as never)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
    await expect(fixture({ listed: false }).caller.scheduleConfirm(command)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(fixture({ signedIn: false }).caller.scheduleResult(recovery)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(enabled.caller.scheduleConfirm(command)).resolves.toEqual(ack);
    const { confirmed, ...payload } = command;
    expect(confirmed).toBe(true);
    expect(enabled.growthCalls()).toEqual([{ client: 'admin', name: 'growth_confirm_target', args: { a: id(1), p: { ...payload, kind: 'schedule' } } }]);
    mocks.member.mockResolvedValue({ level: 'free' });
    await expect(f.caller.scheduleConfirm(command)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    vi.stubEnv('WORKSPACE_SCHEDULE_SIMULATION', '0');
    await expect(fixture({ reply: { data: null, error: null } }).caller.scheduleResult(recovery)).resolves.toBeNull();
    await expect(f.caller.scheduleSave(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const lookup = { ...write, workItemId: id(7) };
    await expect(fixture({ reply: { data: null, error: null } }).caller.scheduleReceipt(lookup)).resolves.toBeNull();
  } finally { vi.unstubAllEnvs(); }
});

it('exposes canvas and simulated outcomes only to the isolated workspace, with server identity and membership', async () => {
  const key = { businessId: id(2), workItemId: id(3) };
  const input = { ...key, publicationId: id(4), requestId: id(5), revision: 1, event: 'published' as const };
  const ack = { publicationId: id(4), revision: 2 };
  const f = fixture({ reply: { data: ack, error: null } });
  const denied = async () => {
    await expect(f.caller.canvas(key)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(f.caller.resolveAttempt(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(f.growthCalls()).toEqual([]);
  };
  try {
    const local = { NODE_ENV: 'development', WORKSPACE_PLATFORM_POSITION: '1', SIM_KEEP_COMPILED: '1',
      SIM_ORIGIN: 'http://127.0.0.1:3000', NEXT_PUBLIC_APP_URL: 'http://127.0.0.1:3000', NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:5000' };
    for (const [k, v] of Object.entries(local)) vi.stubEnv(k, v);
    await denied();
    vi.stubEnv('WORKSPACE_WORK_VERSIONS', '1');
    onStaging();
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'main');
    await denied();
    const hidden = fixture({reply:{data:{...summary, independentWorks:[]},error:null}});
    expect(await hidden.caller.summary({businessId:key.businessId})).not.toHaveProperty('independentWorks');
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'staging');
    const shown = fixture({ reply: { data: { ...summary, independentWorks: [] }, error: null } });
    expect(await shown.caller.summary({ businessId: key.businessId })).toHaveProperty('independentWorks');
    await expect(fixture({ reply: { data: ack, error: null } }).caller.resolveAttempt(input)).resolves.toEqual(ack);
    vi.unstubAllEnvs();
    for (const [k, v] of Object.entries(local)) vi.stubEnv(k, v);
    vi.stubEnv('WORKSPACE_WORK_VERSIONS','1');
    vi.stubEnv('WORKSPACE_PLATFORM_POSITION','0');
    await denied();
    vi.stubEnv('WORKSPACE_PLATFORM_POSITION','1');
    await expect(fixture({ listed: false }).caller.resolveAttempt(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(fixture({ signedIn: false }).caller.resolveAttempt(input)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(f.caller.resolveAttempt({ ...input, actorId:id(6) } as never)).rejects.toMatchObject({ code:'BAD_REQUEST' });
    await expect(f.caller.resolveAttempt({ ...input, event:'cancel' } as never)).rejects.toMatchObject({ code:'BAD_REQUEST' });
    const directory = fixture({reply:{data:{...summary, independentWorks:[], legacyWorks:[id(6)]},error:null}});
    expect(await directory.caller.summary({businessId:id(2)})).toMatchObject({independentWorks:[],legacyWorks:[id(6)]});
    expect(directory.growthCalls()[0].name).toBe('growth_work_summary');
    await expect(f.caller.resolveAttempt(input)).resolves.toEqual(ack);
    expect(f.growthCalls()).toEqual([{client:'admin',name:'growth_resolve_target',args:{a:id(1),p:input}}]);
    mocks.member.mockResolvedValue({level:'free'});
    await expect(f.caller.resolveAttempt(input)).rejects.toMatchObject({code:'FORBIDDEN'});
  } finally { vi.unstubAllEnvs(); }
});

it('gates day tasks by deployment, authenticates reads and restricts both writes to members', async () => {
  const key = { businessId: id(2) };
  const sync = { ...write, op: 'sync' as const, day: '2026-12-29', zone: 'UTC' };
  const edit = { ...sync, op: 'priority' as const, revision: 1, level: 'P1' as const, taskKey: 'draft' };
  const list = { ...key, day: sync.day, zone: sync.zone, recorded: false,
    global: [0, 0], selected: [0, 0], simulated: [0, 0], tasks: [] };
  const page = { ...list, nextOffset: null, snapshot: 'a'.repeat(64) };
  const f = fixture({ reply: { data: [page], error: null } });
  const info = fixture({ reply: { data: { ...summary, bindings: {} }, error: null } });
  const denied = async () => {
    await expect(f.caller.today(key)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(f.caller.dayReceipt(write)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(f.caller.dayApply(sync)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(f.growthCalls()).toEqual([]);
    expect(await info.caller.summary(key)).not.toHaveProperty('dayActorId');
  };
  const local = { NODE_ENV: 'development', WORKSPACE_PLATFORM_POSITION: '1', SIM_KEEP_COMPILED: '1',
    SIM_ORIGIN: 'http://127.0.0.1:3000', NEXT_PUBLIC_APP_URL: 'http://127.0.0.1:3000', NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:5000' };
  try {
    for (const [k, v] of Object.entries(local)) vi.stubEnv(k, v);
    await denied();
    vi.stubEnv('WORKSPACE_DAY_TASKS', '1');
    onStaging();
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'main');
    await denied();
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'staging');
    expect(await info.caller.summary(key)).toHaveProperty('dayActorId', id(1));
    vi.unstubAllEnvs();
    for (const [k, v] of Object.entries(local)) vi.stubEnv(k, v);
    vi.stubEnv('WORKSPACE_DAY_TASKS', '1');
    expect(await info.caller.summary(key)).toHaveProperty('dayActorId', id(1));
    await expect(fixture({ signedIn: false }).caller.today(key)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(fixture({ listed: false }).caller.today(key)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(f.caller.today({ ...key, actor: id(5) } as typeof key)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    const erased = fixture({ reply: { data: null, error: { message: 'GROWTH_NOT_FOUND' } } });
    await expect(erased.caller.today(key)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    for (const input of [sync, edit]) {
      const data = input.op === 'sync' ? { op: input.op, day: input.day } : { op: input.op, day: input.day, revision: 2 };
      const member = fixture({ reply: { data, error: null } });
      await expect(member.caller.dayApply(input)).resolves.toEqual(data);
      expect(member.growthCalls()).toEqual([{ client: 'admin', name: 'growth_day_apply', args: { a: id(1), p: input } }]);
    }
    mocks.member.mockResolvedValue({ level: 'free' });
    for (const cmd of [sync, edit]) await expect(f.caller.dayApply(cmd)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(f.caller.today(key)).resolves.toEqual(list);
    expect(f.growthCalls()).toEqual([{ client: 'admin', name: 'growth_day_pages',
      args: { a: id(1), b: id(2), platform_filter: null, history: null, page_offset: null } }]);
    const lookup = fixture({ reply: { data: null, error: null } });
    await expect(lookup.caller.dayReceipt(write)).resolves.toBeNull();
    expect(lookup.growthCalls()).toEqual([{ client: 'admin', name: 'growth_day_receipt', args: { a: id(1), b: id(2), req: id(50) } }]);
  } finally { vi.unstubAllEnvs(); }
});

it('gates calendar edits locally, binds the actor and returns only an owned receipt after expiry', async () => {
  const key = { businessId: id(2), stageId: id(3) };
  const intent = { businessId: key.businessId, undoOf: id(8) };
  const command = { ...intent, ...write, previewHash: 'a'.repeat(64), trialIds: [] };
  const result = { stageId: key.stageId, changeId: id(9), revision: 1, planRevision: 3, reminderRevision: null };
  const f = fixture({ reply: { data: result, error: null } });
  const denied = async () => {
    await expect(f.caller.planCalendar(key)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(f.caller.planPreview(intent)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(f.caller.planConfirm(command)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(f.caller.planReceipt(write)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(f.growthCalls()).toEqual([]);
  };
  try {
    await denied();
    vi.stubEnv('WORKSPACE_PLAN_CHANGES', '1');
    await denied();
    for (const [k,v] of Object.entries({ NODE_ENV: 'development', WORKSPACE_PLATFORM_POSITION: '1', SIM_KEEP_COMPILED: '1',
      SIM_ORIGIN: 'http://127.0.0.1:3000', NEXT_PUBLIC_APP_URL: 'http://127.0.0.1:3000', NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:5000' })) vi.stubEnv(k,v);
    await expect(fixture({ listed: false }).caller.planCalendar(key)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(f.caller.planConfirm({ ...command, actor: id(4) } as never)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    const stale = fixture({ reply: { data: null, error: { message: 'GROWTH_VERSION_CONFLICT' } } });
    await expect(stale.caller.planPreview(intent)).rejects.toMatchObject({ message: 'GROWTH_VERSION_CONFLICT' });
    await expect(f.caller.planConfirm(command)).resolves.toEqual(result);
    mocks.member.mockResolvedValue({ level: 'free' });
    await expect(f.caller.planConfirm(command)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(f.caller.planReceipt(write)).resolves.toEqual(result);
    expect(f.growthCalls()).toEqual([
      { client:'admin', name:'growth_plan_confirm', args:{ a:id(1), p:command } },
      { client:'admin', name:'growth_plan_receipt', args:{ a:id(1), b:id(2), req:write.requestId } },
    ]);
  } finally { vi.unstubAllEnvs(); }
});
