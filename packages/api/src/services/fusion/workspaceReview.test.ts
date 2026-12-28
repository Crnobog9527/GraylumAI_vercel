/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { beforeEach, expect, it, vi } from 'vitest';
import { workspaceReview, reportInput } from './workspaceReview';

const mocks = vi.hoisted(() => ({
  read: vi.fn(), report: vi.fn(), rounds: vi.fn(), allowed: vi.fn(), businesses: vi.fn(), membership: vi.fn(), settings: vi.fn(),
}));
vi.mock('../artifacts/workbench', () => ({ workbenchService: () => mocks }));
vi.mock('../firstLoopAccess', () => ({ positionsOn: () => true, simulationRegistration: 'sim-blank-seven', simulationAllowed: mocks.allowed }));
vi.mock('../opc/businessArchive', () => ({ listBusinesses: mocks.businesses }));
vi.mock('../membershipEntitlements', () => ({ readMembershipEntitlements: mocks.membership }));
vi.mock('./settings', () => ({ readFusionSettings: mocks.settings }));

const target = { businessId: crypto.randomUUID(), draftId: crypto.randomUUID(), roundId: crypto.randomUUID() };
const projectId = crypto.randomUUID();
const source = { ...target, versionId: crypto.randomUUID(), acceptedCredits: 1730, maxRounds: 2 };
const actor = crypto.randomUUID();
const document = { available: true, sourceAvailable: true, id: source.versionId,
  report: { generatedReport: { body: '导语\n## 受众\n旧人群\n## 方向\n旧方向\n## 计划\n保持不动' } } };
const rpc = vi.fn();
const client = workspaceReview({ rpc } as never, {} as never, actor);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.allowed.mockResolvedValue(true);
  mocks.membership.mockResolvedValue({ level: 'gold', allowFusionReview: true });
  mocks.settings.mockResolvedValue({ review: { enabled: true, maxRounds: 2, fixedPriceCredits: 1730 } });
  mocks.businesses.mockResolvedValue([{ businessId: target.businessId, currentSourceVersionId: 'newer',
    drafts: [{ draftId: target.draftId, projectId }] }]);
  mocks.rounds.mockResolvedValue([{ state: 'draft' }, { ...target, state: 'published', version: 1, createdAt: '2026-01-01' }]);
  mocks.read.mockResolvedValue({ workflow: { id: 'formal' } });
  mocks.report.mockResolvedValue(document);
  rpc.mockResolvedValue({ data: { draftId: target.draftId, projectId, conversationDeleted: false } });
});

it('reads only published history, quotes before review, resumes and merges only the selected section', async () => {
  const history = await client.history({ businessId: target.businessId });
  expect(history.rows).toHaveLength(1);
  expect(mocks.rounds).toHaveBeenCalledWith(projectId);
  expect(history.rows[0]).not.toHaveProperty('body');
  expect(await client.read(target)).toMatchObject({ current: false, canRestore: true, result: null, quote: { credits: 1730, maxRounds: 2 } });
  expect(mocks.report).toHaveBeenCalledWith(projectId, target.roundId);
  const receipt = await client.start(source);
  expect(await client.start(source)).toEqual(receipt);
  const pending = { ...target, reviewId: (await client.read(target)).quote!.requestId };
  expect(await client.read(pending)).toEqual(await client.read({ ...target, ...receipt }));
  mocks.settings.mockResolvedValueOnce({ review: { enabled: true, maxRounds: 2, fixedPriceCredits: 2000 } });
  await expect(client.read(pending)).rejects.toThrow('UNAVAILABLE');
  const request = { ...target, ...receipt };
  const review = await client.read(request);
  expect(review.result).toMatchObject({ state: 'completed', opinions: [{ section: '受众' }, { section: '方向' }] });
  expect(await client.read(request)).toEqual(review);
  const first = { section: '受众', use: 'revised' as const };
  const merged = await client.compose({ ...request, choices: [first, { section: '方向', use: 'original' }] });
  expect(merged.adopted).toEqual(['受众']);
  expect(merged.body).toContain('目标读者');
  expect(merged.body).toContain('旧人群\n## 方向\n旧方向\n## 计划\n保持不动');
  expect(merged.body).not.toContain('评论里');
  await expect(client.compose({ ...request, choices: [first, first] })).rejects.toThrow('INVALID');
  expect(rpc.mock.calls.every(([name, args]) => name === 'opc_query' && args.p_actor_id === actor)).toBe(true);
});

it('denies free, unapproved, cross-brand, revoked and unavailable versions, including previously issued receipts', async () => {
  const receipt = await client.start(source);
  const request = { ...target, ...receipt };
  expect(reportInput.safeParse({ ...request, shareId: 'public' }).success).toBe(false);
  await expect(client.read({ ...request, businessId: 'other' })).rejects.toThrow('UNAVAILABLE');
  await expect(client.read({ ...request, draftId: 'other' })).rejects.toThrow('UNAVAILABLE');
  mocks.allowed.mockResolvedValueOnce(false);
  await expect(client.history(target)).rejects.toThrow('UNAVAILABLE');
  mocks.membership.mockResolvedValueOnce({ level: 'free' });
  await expect(client.read(target)).rejects.toThrow('UNAVAILABLE');
  rpc.mockResolvedValueOnce({ error: { message: 'OPC_DENIED' } });
  await expect(client.read(request)).rejects.toThrow('UNAVAILABLE');
  mocks.report.mockResolvedValueOnce({ ...document, sourceAvailable: false });
  await expect(client.read(request)).rejects.toThrow('UNAVAILABLE');
  mocks.report.mockResolvedValueOnce({ ...document, id: 'other' });
  await expect(client.compose({ ...request, choices: [] })).rejects.toThrow('UNAVAILABLE');
  await expect(client.read({ ...request, roundId: 'other' })).rejects.toThrow('UNAVAILABLE');
  mocks.membership.mockResolvedValue({ level: 'pro', allowFusionReview: false });
  expect((await client.read(target)).quote).toBeNull();
  await expect(client.start(source)).rejects.toThrow('UNAVAILABLE');
  await expect(client.read(request)).rejects.toThrow('UNAVAILABLE');
});

it('refuses stale quotes, disabled review and a changed source, and never counts a failed simulation as successful', async () => {
  await expect(client.start({ ...source, acceptedCredits: 1 })).rejects.toThrow('ESTIMATE_CHANGED');
  await expect(client.start({ ...source, versionId: 'other' })).rejects.toThrow('ESTIMATE_CHANGED');
  mocks.settings.mockResolvedValueOnce({ review: { enabled: false } });
  await expect(client.start(source)).rejects.toThrow('UNAVAILABLE');
  mocks.report.mockResolvedValue({ ...document, report: { generatedReport: { body: '## 一章\n不足' } } });
  const request = { ...target, ...await client.start(source) };
  expect((await client.read(request)).result).toEqual({ state: 'failed' });
  await expect(client.compose({ ...request, choices: [] })).rejects.toThrow('UNAVAILABLE');
});

it('preserves saved charts and edited-field markers for history and partial adoption', async () => {
  const data = { data: { summary: '只在图表里出现', audience: { core: '手作新手' } }, textEdited: ['audience'], dropped: [] };
  mocks.report.mockResolvedValue({ ...document, report: { generatedReport: { ...document.report.generatedReport, data } } });
  expect(await client.read(target)).toMatchObject({ strategy: data });
  const receipt = await client.start(source);
  const result = await client.compose({ ...target, ...receipt, choices: [
    { section: '受众', use: 'revised' }, { section: '方向', use: 'original' },
  ] });
  expect(result).toMatchObject({ strategy: data, adopted: ['受众'] });
  mocks.settings.mockRejectedValueOnce(new Error('FUSION_SETTINGS_INVALID'));
  expect(await client.read(target)).toMatchObject({ quote: null, strategy: data });
});

it('resolves brand and platform versions independently, including an older active platform round', async () => {
  const drafts = [{ draftId: 'shared', projectId: 'brand' }, { draftId: 'specific', projectId: 'social' }];
  mocks.businesses.mockResolvedValue([{ businessId: target.businessId, currentSourceVersionId: 'shared-v1', drafts }]);
  mocks.rounds.mockImplementation(async (project: string) => (project === 'brand' ? [1] : [1, 2]).map(version => ({
    state: 'published', version, roundId: project + version, createdAt: '2026-12-0' + (version + Number(project === 'social')) + 'T00:00:00Z',
  })));
  rpc.mockImplementation(async (_, args) => {
    const draft = drafts.find(d => d.draftId === args.p_draft_id);
    return { data: draft ? { ...draft, conversationDeleted: false,
      accountRevision: draft.projectId === 'social' ? { accountProjectId: 'account' } : null }
      : { accounts: [{ projectId: 'account', platform: 'tiktok', sourceVersionId: 'social1' }] } };
  });
  mocks.report.mockImplementation(async (_project, round) => ({ ...document, id: round === 'brand1' ? 'shared-v1' : round }));
  const { rows } = await client.history(target);
  expect(rows).toMatchObject([
    { version: 1, platform: null, current: true },
    { version: 1, platform: 'tiktok', current: true },
    { version: 2, platform: 'tiktok', current: false },
  ]);
  expect(await client.read({ ...target, draftId: 'specific', roundId: 'social1' })).toMatchObject({ current: true, platform: 'tiktok', canRestore: false });
  expect(await client.read({ ...target, draftId: 'specific', roundId: 'social2' })).toMatchObject({ current: false, canRestore: false });
  mocks.rounds.mockRejectedValueOnce(new Error('ARTIFACT_DENIED'));
  expect((await client.history(target)).rows.map(r => r.platform)).toEqual(['tiktok', 'tiktok']);
  mocks.rounds.mockRejectedValueOnce(new Error('ARTIFACT_UNAVAILABLE'));
  await expect(client.history(target)).rejects.toThrow('ARTIFACT_UNAVAILABLE');
});

it('keeps a simulated historical round readable without offering restoration', async () => {
  mocks.read.mockResolvedValueOnce({ workflow: { id: 'sim-blank-seven' } });
  expect(await client.read(target)).toMatchObject({ canRestore: false, current: false });
  expect(mocks.read).toHaveBeenCalledWith(projectId, target.roundId);
});
