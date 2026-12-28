/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';

// In-memory stand-ins for the database record (0236/0256) and group admission. The decision logic (reviewCore), prompts
// and host checks under test are the real ones.
//
// Production note: a review is started and advanced by turn/jury.ts. The `driver` below is TEST-ONLY: it drives the
// in-memory record with the same reviewCore the jury uses, to keep the shared decision logic covered. Old scenario ->
// new test (scenarios of the removed BILL2 flow that are not driven here):
//  - estimate / fixed price / acceptedCredits refusal -> turn/jury.test.ts 'jury frozen price', 'jury estimate quotes'
//  - retried start returns the existing review -> turn/jury.test.ts 'a repeat of the request finds its review'
//  - price rose / setting changed / seat above its cap ends the step -> turn/jury.test.ts 'a price changed since the start',
//    'a switch turned off, a lost membership...', 'a seat above its frozen cap'
//  - ended review claims nothing -> turn/jury.test.ts 'an ended review or one on the BILL2 path is not advanced'
//  - report too large before first claim -> the size check itself (reviewCore.fitsWhenSent, called by turn/jury.ts at open) is
//    'a report too large for one call does not fit' below; the open-time wiring has no jury.test.ts case
//  - re-judging a saved body that has no verdict, and the archived legacy summary re-judge (fusion_call_verdict, removed with
//    the BILL2 review): none on the turn path; its saved answers carry the verdict from the call itself
type Call = { groupId: string; runId: string; callId: string; modelId: string; phase: string; dispatched: boolean;
  verdict: string | null; settled: boolean; state: string; dispatchedAt?: string; settledAt?: string };
const raceReservation = vi.hoisted(() => ({ value: null as Record<string, unknown> | null }));
const sourceBody = vi.hoisted(() => ({ value: null as string | null }));
const applyRefusal = vi.hoisted(() => ({ value: '' }));
const caps = vi.hoisted(() => [] as Array<{ opinion: number; summary: number }>);
const requests = vi.hoisted(() => [] as Array<{ modelId: string; phase: string; input: string; instructions?: string }>);
// The reviewing user's profile language (Owner 2026-10-24); null means none set.
const profile = vi.hoisted(() => ({ replyLanguage: null as string | null }));
const clock = vi.hoisted(() => ({ t: Date.parse('2026-10-14T00:00:00Z'), next() { this.t += 1000; return new Date(this.t).toISOString(); } }));
const db = vi.hoisted(() => ({ review: null as Record<string, unknown> | null, calls: [] as Call[], outputs: new Map<string, string>(),
  savedAt: new Map<string, string>(),
  groups: new Map<string, { groupId: string; runs: Array<{ runId: string; index: number; phase: string; body: string; call: { model: string } }> }>() }));
const ids = { reviewers: ['00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000a3'],
  summary: '00000000-0000-4000-8000-0000000000b1' };
const positioned = vi.hoisted(() => ({ preview: vi.fn(), apply: vi.fn(), receipt: vi.fn() }));
vi.mock('../workspaceV3/access', () => ({ readWorkspaceV3Access: async () => ({ enabled: true }) }));
vi.mock('./reviewPosition', () => ({
  reviewPosition: (_db: unknown, _actor: string, _draft: string, p: { positionBusinessId?: string }) =>
    p.positionBusinessId ? positioned : null,
}));
vi.mock('./reviewPrompts', async original => ({ ...(await original<typeof import('./reviewPrompts')>()),
  resolveReviewSkill: async () => ({ skillId: '00000000-0000-4000-8000-0000000000c1', revisionId: '00000000-0000-4000-8000-0000000000c2', packageHash: 'a'.repeat(64) }),
  readReviewSkill: async () => ({ reviewer: 'review', summary: 'summarize', rubric: 'rubric' }) }));
vi.mock('./reviewRecord', async original => {
  const real = await original<typeof import('./reviewRecord')>();
  const view = () => ({ ...db.review!, calls: db.calls.map(c => ({ ...c })) });
  return { ...real, reviewRecord: () => ({
    start: async (input: { config: unknown; requestId: string }) => { db.review = { reviewId: randomUUID(), requestId: input.requestId, state: 'running', round: 1, phase: 'review', attempt: 1,
      draftId: randomUUID(), sourceVersionId: randomUUID(), sourceSessionId: randomUUID(), versionHash: 'h',
      materials: { s1: { goal: { value: '旧目标', status: 'confirmed' } } }, materialsHash: 'a'.repeat(64), config: input.config, steps: [],
      outcome: null, revisionId: null, endedAt: null, adoption: null }; return view(); },
    read: async () => db.review ? view() : null,
    recordAdoption: async (_id: string, adoption: Record<string, unknown>) => {
      // A concurrent confirmation of the same request that reserved first (test hook).
      if (raceReservation.value && !db.review!.adoption) { db.review!.adoption = raceReservation.value; raceReservation.value = null; }
      const prior = db.review!.adoption as Record<string, unknown> | null;
      if (prior && prior.requestId !== adoption.requestId) throw new Error('FUSION_REVIEW_ADOPTED');
      if (prior && prior.state === 'reserved' && adoption.state === 'reserved') return view(); // replay, payload unchecked
      if (prior && prior.state === 'reserved' && adoption.state === 'recorded' && adoption.decision !== prior.decision
        && adoption.decision !== 'refused') throw new Error('FUSION_REVIEW_ADOPTED');
      if (!prior || (prior.state === 'reserved' && adoption.state === 'recorded')) db.review!.adoption = { ...adoption, at: clock.next() };
      return view();
    },
    replay: async (input: { requestId: string }) => db.review && db.review.requestId === input.requestId ? view() : null,
    claim: async (_id: string, at: { round: number; phase: string; attempt: number }, groupId: string, items: Array<{ runId: string; payload: { model: string } }>) => {
      const key = `review:${at.round}:${at.phase}:${at.attempt}`;
      (db.review!.steps as unknown[]).push({ ...at, groupId, stepKey: key, claimedAt: clock.next() });
      for (const item of items) db.calls.push({ groupId, runId: item.runId, callId: randomUUID(), modelId: item.payload.model,
        phase: at.phase === 'review' ? 'fusion_review' : 'fusion_summary', dispatched: false, verdict: null, settled: false, state: 'prepared' });
      return { state: 'claimed', calls: [] };
    },
    advance: async (_id: string, _from: unknown, to: Record<string, unknown>) => {
      if (to.state === 'running') Object.assign(db.review!, { round: to.round, phase: to.phase, attempt: to.attempt });
      else Object.assign(db.review!, { state: to.state, outcome: to.outcome, revisionId: to.revisionId ?? null, endedAt: clock.next() });
      return view();
    },
    close: async (_id: string, state: string) => { db.review!.state = state; return view(); },
  }) };
});
import { reviewFlow } from './review';
import { summaryRequest } from './reviewPrompts';
import { checkRevision, DECISIONS, parseOpinion } from './hostChecks';
import { reviewCore, config as reviewConfig, type FusionMember, type Source } from './reviewCore';
import { ENDED_STATES, reviewRecord, type ReviewPosition, type ReviewView } from './reviewRecord';
import { readReplyLocale } from '../turn/agent/replyLanguage';
import { derivedUuid } from './derivedUuid';
import { reviewerRequest, reviewLanguageRule, reviewLocale } from './reviewPrompts';

const sections = ['定位', '结语'];
const original = '## 定位\n原定位\n## 结语\n原结语';
const admin = { rpc: async (name: string, args: Record<string, unknown>) => {
  if (name === 'fusion_review_preview') return { data: { reportBytes: 2000, materialsBytes: 500, reportSentBytes: 2200, materialsSentBytes: 600, fieldCount: 1 }, error: null };
  if (name === 'fusion_review_source') return { data: { body: sourceBody.value ?? original, sections, maxCharacters: 12000, declared: [{ stepId: 's1', fieldIds: ['goal'] }] }, error: null };
  if (name === 'fusion_call_output_read') { const body = db.outputs.get(String(args.p_call_id));
    return { data: body ? { body, savedAt: db.savedAt.get(String(args.p_call_id)) } : null, error: null }; }
  if (name === 'fusion_call_verdict') { const call = db.calls.find(c => c.callId === args.p_call_id)!; call.verdict = String(args.p_verdict); return { data: call.verdict, error: null }; }
  throw new Error('unexpected ' + name);
}, from: (table: string) => {
  if (table !== 'profiles') throw new Error('unexpected ' + table);
  const q = { select: () => q, eq: () => q, single: async () => ({ data: { reply_language: profile.replyLanguage }, error: null }) };
  return q;
} } as unknown as SupabaseClient;
const opinion = (severity: string | null, verdict: 'keep' | 'change' = 'keep', debate: boolean | string[] = false) => JSON.stringify({
  decisions: DECISIONS.map(decision => ({ decision, strongestCase: '最强理由', strongestAlternative: '最强替代', verdict, basis: '依据' })),
  issues: severity ? [{ location: '定位', perspective: '目标受众：上班族', problem: '定位太泛，上班族看不出能得到什么具体的好处和结果',
    suggestion: '写清楚给上班族的具体好处，例如下班三十分钟就能做好一顿饭', severity }] : [],
  ...(debate ? { responses: (debate === true ? [] : debate).flatMap(seat => DECISIONS.map(decision =>
    ({ reviewer: seat, decision, strongestView: `${seat} 在这个决定上的最强观点`, stance: 'agree', reason: '有道理' }))) } : {}) });
const seatOf = (modelId: string) => String.fromCharCode(65 + ids.reviewers.indexOf(modelId));
const othersOf = (modelId: string) => ['A', 'B', 'C'].filter(seat => seat !== seatOf(modelId));
const revision = (value: string) => JSON.stringify({
  adjudication: [{ section: '定位', issue: '定位太泛', reviewers: ['A', 'B'], single: false, disputed: false, adopted: true,
    opinion: '定位要写清人群', reason: '原文确实没写清', fix: '点明给上班族省时间' }],
  body: `## 定位\n${value}\n## 结语\n原结语`,
  steps: [{ stepId: 's1', fields: [{ fieldId: 'goal', value, changed: true }] }],
  changeNotes: [{ section: '定位', wordingOnly: false, note: '更具体', fields: [{ stepId: 's1', fieldId: 'goal' }] }] });

type Verdict = 'usable' | 'format_invalid' | 'revision_invalid';
type Group = { groupId: string; runs: Array<{ runId: string; index: number; phase: string; body: string; call: { model: string } }> };
// Stand-in for group admission: one frozen run per member, the same request id gives the same group back.
const admitGroup = (input: { requestId: string; members: FusionMember[]; outputTokens: { opinion: number; summary: number } }) => {
  caps.push(input.outputTokens);
  const existing = db.groups.get(input.requestId);
  if (existing) return { ...existing, replayed: true };
  const group: Group = { groupId: randomUUID(), runs: input.members.map((m, index) => ({ runId: randomUUID(), index, phase: m.phase,
    body: m.request.input, call: { model: m.modelId } })) };
  requests.push(...input.members.map(m => ({ modelId: m.modelId, phase: m.phase, input: m.request.input, instructions: m.request.instructions })));
  db.groups.set(input.requestId, group);
  return { ...group, replayed: false };
};
const stepKey = (at: ReviewPosition) => `review:${at.round}:${at.phase}:${at.attempt}`;
// TEST-ONLY driver (see the note at the top): start / continue / dispatch over the in-memory record, with the real reviewCore.
function driver(deps: { admin: SupabaseClient; actorId: string;
  executor: { run: (run: unknown, claimed: { runId: string; id: string; state: string; fresh: boolean }, judge: (text: string) => Verdict) => Promise<unknown> } }) {
  const { admin, actorId } = deps;
  // The module mock above supplies the in-memory start / claim / advance; the production record keeps only read, replay, adoption and fee.
  const record = reviewRecord(admin, actorId) as ReturnType<typeof reviewRecord> & {
    start: (input: Record<string, unknown>) => Promise<ReviewView>;
    claim: (id: string, at: ReviewPosition, groupId: string, items: Array<{ runId: string; payload: never }>) => Promise<unknown>;
    advance: (id: string, from: ReviewPosition, to: Record<string, unknown>) => Promise<ReviewView> };
  const core = reviewCore(admin, actorId);
  const done = (call: ReviewView['calls'][number]) => call.verdict !== null;
  async function claimStep(view: ReviewView, src: Source, at: ReviewPosition, models: string[]) {
    const cfg = reviewConfig.parse(view.config);
    const members = await core.buildMembers(view, src, at, models);
    const group = admitGroup({ requestId: derivedUuid(`${view.reviewId}:${stepKey(at)}`), members,
      outputTokens: { opinion: cfg.opinionTokens, summary: cfg.summaryTokens } });
    return record.claim(view.reviewId, at, group.groupId, group.runs.map(run => ({ runId: run.runId, payload: run.call as never })));
  }
  const finish = (view: ReviewView, state: 'completed' | 'incomplete' | 'revision_failed', outcome: Record<string, unknown>) =>
    record.advance(view.reviewId, { round: view.round, phase: view.phase, attempt: view.attempt }, { state, outcome });
  return {
    async start(input: { requestId: string; draftId: string; sourceVersionId: string }) {
      const replyLocale = await readReplyLocale(admin, actorId);
      return record.start({ ...input, config: { estimateUsd: '1', estimateCredits: 1500, maxRounds: 2, reviewers: ids.reviewers,
        evidence: true, roles: ids.reviewers.map(() => null), summary: ids.summary, opinionTokens: 1000, summaryTokens: 2000,
        skill: { skillId: '00000000-0000-4000-8000-0000000000c1', revisionId: '00000000-0000-4000-8000-0000000000c2', packageHash: 'a'.repeat(64) },
        replyLocale } } as never);
    },
    async continue(reviewId: string): Promise<{ review: ReviewView; calls: ReviewView['calls'] }> {
      let view = (await record.read(reviewId))!;
      if (ENDED_STATES.has(view.state)) return { review: view, calls: [] };
      const src = await core.readSource(reviewId);
      const cfg = reviewConfig.parse(view.config);
      for (let guard = 0; guard < 8; guard++) {
        if (ENDED_STATES.has(view.state)) return { review: view, calls: [] };
        const at: ReviewPosition = { round: view.round, phase: view.phase, attempt: view.attempt };
        const current = view.calls.filter(call => view.steps.some(s => s.groupId === call.groupId && s.stepKey === stepKey(at)));
        const models = at.phase === 'review' ? cfg.reviewers : [cfg.summary];
        if (!current.length) {
          const here = core.callsAt(view, at.round, at.phase === 'review' ? 'review' : 'summary');
          const pending = models.filter(id => !here.some(call => done(call) && !(call.verdict === 'no_delivery' && !call.dispatched) && call.modelId === id));
          await claimStep(view, src, at, pending.length ? pending : models);
          view = (await record.read(reviewId))!;
          return { review: view, calls: view.calls.filter(call => !done(call)) };
        }
        if (current.some(call => !done(call))) return { review: view, calls: current.filter(call => !done(call)) };
        const next = await core.decide(view, src, at);
        view = next.state === 'running' ? await record.advance(reviewId, at, next) : await finish(view, next.state, next.outcome);
      }
      return { review: view, calls: [] };
    },
    async dispatch(reviewId: string, callId: string) {
      const view = await record.read(reviewId);
      if (!view || ENDED_STATES.has(view.state)) throw new Error('FUSION_REVIEW_ENDED');
      const call = view.calls.find(c => c.callId === callId);
      const step = call && view.steps.find(s => s.groupId === call.groupId);
      if (!call || !step || call.dispatched || call.verdict !== null) throw new Error('FUSION_REVIEW_STEP_CONFLICT');
      const group = db.groups.get(derivedUuid(`${reviewId}:${step.stepKey}`));
      const run = group?.runs.find(r => r.runId === call.runId);
      if (!run) throw new Error('FUSION_REVIEW_STEP_CONFLICT');
      const src = await core.readSource(reviewId);
      const rules = await core.opinionRules(view, src, step.round, call.modelId ?? null);
      const judge = (text: string): Verdict => run.phase === 'fusion_review'
        ? (parseOpinion(text, rules) ? 'usable' : 'format_invalid')
        : (checkRevision(text, core.revisionInput(view, src)).ok ? 'usable' : 'revision_invalid');
      return deps.executor.run(run, { runId: call.runId, id: callId, state: call.state, fresh: false }, judge);
    },
  };
}
function setup(script: (call: Call) => string | null, refuse?: string, positionBusinessId?: string) {
  const answer: { decision?: string; versionId?: string } = {};
  const proposals: unknown[] = [];
  const applied: unknown[] = [];
  const declined: unknown[] = [];
  const decline = vi.fn(async (input: { requestId: string }) => { declined.push(input); return null; });
  const executor = { run: vi.fn(async (_run: unknown, claimed: { id: string }, judge: (text: string) => string) => {
    const call = db.calls.find(c => c.callId === claimed.id)!;
    call.dispatched = true; call.dispatchedAt = clock.next();
    const text = script(call);
    if (text === null) { call.verdict = 'no_delivery'; call.settled = true; call.settledAt = clock.next(); return { state: 'judged', verdict: 'no_delivery' }; }
    db.outputs.set(call.callId, text); db.savedAt.set(call.callId, clock.next());
    call.verdict = judge(text); call.settled = true; call.settledAt = clock.next();
    return { state: 'judged', verdict: call.verdict, text };
  }) };
  const actorId = randomUUID();
  const flow = { ...reviewFlow({ admin, actorId,
    propose: async input => { if (refuse) throw new Error(refuse); proposals.push(input);
      return { ...answer, positionBusinessId, revisionId: '00000000-0000-4000-8000-0000000000d1', diffHash: 'f'.repeat(64), diff: { changes: [], cascade: [] } }; },
    apply: async input => { if (applyRefusal.value) throw new Error(applyRefusal.value); applied.push(input);
      return { versionId: '00000000-0000-4000-8000-0000000000e1' }; },
    decline }),
    ...driver({ admin, actorId, executor: executor as never }) };
  const runAll = async () => {
    const step = await flow.continue(String(db.review!.reviewId));
    for (const call of step.calls) await flow.dispatch(String(db.review!.reviewId), call.callId);
    return step;
  };
  return { flow, proposals, applied, declined, decline, runAll, answer };
}

describe('review flow', () => {
  beforeEach(() => { db.review = null; db.calls = []; db.outputs.clear(); db.savedAt.clear(); db.groups.clear(); requests.length = 0; profile.replyLanguage = null; caps.length = 0; });

  it('shows platform impact before reserving adoption and rejects a changed account set', async () => {
    const t = setup(call => call.phase === 'fusion_summary' ? revision('新目标') : opinion('major'), undefined, randomUUID());
    await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    await t.runAll();
    await t.runAll();
    await t.flow.continue(String(db.review!.reviewId));
    const choice = { reviewId: String(db.review!.reviewId), requestId: randomUUID(),
      choices: [{ section: '定位', use: 'revised' as const }] };
    const impact = { hash: 'a'.repeat(64), accounts: [{ platform: 'youtube', name: '主平台', follow: true }] };
    positioned.preview.mockResolvedValue(impact);
    expect(await t.flow.adopt(choice)).toMatchObject({ state: 'proposed', impact });
    const confirm = { ...choice, expectedDiffHash: 'f'.repeat(64), decision: 'apply' as const };
    await expect(t.flow.confirmAdoption({ ...confirm, positionHash: 'b'.repeat(64) })).rejects.toThrow('FUSION_ADOPTION_STALE');
    expect(db.review!.adoption).toBeNull();
    const versionId = randomUUID();
    positioned.apply.mockResolvedValue(versionId);
    expect(await t.flow.confirmAdoption({ ...confirm, positionHash: impact.hash })).toMatchObject({ versionId });
    expect(positioned.apply).toHaveBeenCalledWith(expect.any(String), impact.hash);
    expect(t.applied).toEqual([]);
    expect(db.review!.adoption).toMatchObject({ state: 'recorded', decision: 'apply', versionId });
  });

  it.each([true, false])('recovers a lost decline response only for its own decision (same request: %s)', async same => {
    const t = setup(call => call.phase === 'fusion_summary' ? revision('新目标') : opinion('major'), undefined, randomUUID());
    await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    await t.runAll();
    await t.runAll();
    await t.flow.continue(String(db.review!.reviewId));
    const choice = { reviewId: String(db.review!.reviewId), requestId: randomUUID(), choices: [{ section: '定位', use: 'revised' as const }] };
    positioned.preview.mockReset().mockResolvedValueOnce({ hash: 'a'.repeat(64), accounts: [] })
      .mockRejectedValue(new Error('REPORT_REVISION_DECIDED'));
    await t.flow.adopt(choice);
    t.decline.mockImplementationOnce(async () => {
      t.answer.decision = 'declined';
      throw new Error('REPORT_UNAVAILABLE');
    });
    await expect(t.flow.confirmAdoption({ ...choice, expectedDiffHash: 'f'.repeat(64), decision: 'decline' }))
      .rejects.toThrow('REPORT_UNAVAILABLE');
    expect(db.review!.adoption).toMatchObject({ state: 'reserved', decision: 'decline' });
    await expect(t.flow.adopt({ ...choice, requestId: randomUUID() })).rejects.toThrow('FUSION_REVIEW_ADOPTED');
    if (!same) t.decline.mockRejectedValueOnce(new Error('REPORT_REVISION_DECIDED'));
    if (same) {
      const done = { state: 'recorded', versionId: null, adopted: [], kept: ['定位', '结语'] };
      expect(await t.flow.adopt(choice)).toEqual(done);
      expect(db.review!.adoption).toMatchObject({ ...done, decision: 'decline', requestId: choice.requestId });
      expect(await t.flow.adopt(choice)).toEqual(done);
    } else {
      await expect(t.flow.adopt(choice)).rejects.toThrow('REPORT_REVISION_DECIDED');
      expect(db.review!.adoption).toMatchObject({ state: 'recorded', decision: 'refused', refusal: 'REPORT_REVISION_DECIDED' });
    }
    expect(t.decline).toHaveBeenCalledTimes(2);
    expect(t.decline.mock.calls[1]).toEqual(t.decline.mock.calls[0]);
    expect(positioned.preview).toHaveBeenCalledTimes(1);
    expect(t.applied).toEqual([]);
  });

  it('re-previews a reserved adoption after a rename, then recovers the committed version after a lost response', async () => {
    const t = setup(call => call.phase === 'fusion_summary' ? revision('新目标') : opinion('major'), undefined, randomUUID());
    await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    await t.runAll(); await t.runAll(); await t.flow.continue(String(db.review!.reviewId));
    const choice = { reviewId: String(db.review!.reviewId), requestId: randomUUID(), choices: [{ section: '定位', use: 'revised' as const }] };
    const h1 = 'a'.repeat(64), h2 = 'b'.repeat(64);
    positioned.preview.mockResolvedValue({ hash: h1, accounts: [] });
    await t.flow.adopt(choice);
    const real = await vi.importActual<typeof import('./reviewPosition')>('./reviewPosition');
    const conflict = { rpc: async () => ({ data: null, error: { message: 'GROWTH_VERSION_CONFLICT', code: 'PT409' } }) };
    const flow = real.reviewPosition(conflict as never, randomUUID(), randomUUID(),
      { positionBusinessId: randomUUID(), revisionId: randomUUID(), diffHash: 'f'.repeat(64) })!;
    positioned.apply.mockReset().mockRejectedValueOnce(new Error('FUSION_REVIEW_UNAVAILABLE')).mockImplementationOnce(flow.apply);
    const confirm = { ...choice, expectedDiffHash: 'f'.repeat(64), decision: 'apply' as const, positionHash: h1 };
    await expect(t.flow.confirmAdoption(confirm)).rejects.toThrow('FUSION_REVIEW_UNAVAILABLE');
    await expect(t.flow.confirmAdoption(confirm)).rejects.toThrow('FUSION_ADOPTION_STALE');
    expect(db.review!.adoption).toMatchObject({ state: 'reserved', decision: 'apply' });
    positioned.preview.mockResolvedValue({ hash: h2, accounts: [] });
    expect(await t.flow.adopt(choice)).toMatchObject({ impact: { hash: h2 } });
    const versionId = randomUUID();
    positioned.apply.mockImplementationOnce(async () => {
      Object.assign(t.answer, { decision: 'applied', versionId });
      throw new Error('FUSION_REVIEW_UNAVAILABLE');
    });
    await expect(t.flow.confirmAdoption({ ...confirm, positionHash: h2 })).rejects.toThrow('FUSION_REVIEW_UNAVAILABLE');
    const decision = positioned.apply.mock.calls[0][0];
    expect(positioned.apply.mock.calls[2]).toEqual([decision, h2]);
    positioned.receipt.mockResolvedValueOnce(versionId);
    expect(await t.flow.adopt(choice)).toMatchObject({ state: 'recorded', versionId });
    expect(positioned.receipt).toHaveBeenCalledWith(decision);
    expect(db.review!.adoption).toMatchObject({ state: 'recorded', decision: 'apply', versionId });
    expect(positioned.apply).toHaveBeenCalledTimes(3);
  });

  it('without a split: round 1, one summary, proposes the revision to R14, never re-reviewed by the panel', async () => {
    const t = setup(call => call.phase === 'fusion_summary' ? revision('新目标') : opinion('major'));
    const started = await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    expect(started.config).toMatchObject({ maxRounds: 2, reviewers: ids.reviewers, summary: ids.summary });
    expect((await t.runAll()).calls.map(c => c.modelId)).toEqual(ids.reviewers);
    expect((await t.runAll()).calls.map(c => c.modelId)).toEqual([ids.summary]);
    expect(db.review).toMatchObject({ round: 1, phase: 'summary' });
    const end = await t.flow.continue(String(db.review!.reviewId));
    expect(end.review).toMatchObject({ state: 'completed',
      outcome: { kind: 'revised', debated: false, reviewedByPanel: false, awaitingChoice: true } });
    // Nothing reaches R14 until the user chooses section by section.
    expect(t.proposals).toEqual([]);
    expect((await t.flow.events(String(db.review!.reviewId))).ended).toBe(false);
    const choice = { reviewId: String(db.review!.reviewId), requestId: '00000000-0000-4000-8000-0000000000f1',
      choices: [{ section: '定位', use: 'revised' as const }] };
    // Step 1 only proposes and returns the diff (with cascade) for the user to see; nothing is applied yet.
    const proposed = await t.flow.adopt(choice);
    expect(proposed).toMatchObject({ state: 'proposed', diffHash: 'f'.repeat(64), diff: { cascade: [] }, adopted: ['定位'], kept: ['结语'] });
    expect(t.applied).toEqual([]);
    await expect(t.flow.confirmAdoption({ ...choice, expectedDiffHash: 'e'.repeat(64), decision: 'apply' })).rejects.toThrow('FUSION_ADOPTION_STALE');
    const adopted = await t.flow.confirmAdoption({ ...choice, expectedDiffHash: 'f'.repeat(64), decision: 'apply' });
    expect(adopted).toEqual({ state: 'recorded', versionId: '00000000-0000-4000-8000-0000000000e1', adopted: ['定位'], kept: ['结语'] });
    // Both steps propose the same R14 request (R14 replays it), so the user applies exactly the diff they saw.
    expect(new Set(t.proposals.map(p => JSON.stringify(p))).size).toBe(1);
    expect(t.proposals[0]).toEqual(expect.objectContaining({ body: '## 定位\n新目标\n## 结语\n原结语', fields: { s1: { goal: '新目标' } } }));
    expect(t.applied).toEqual([expect.objectContaining({ revisionId: '00000000-0000-4000-8000-0000000000d1', expectedDiffHash: 'f'.repeat(64) })]);
    const after = await t.flow.events(String(db.review!.reviewId));
    expect(after.ended).toBe(true);
    expect(after.events.at(-1)).toMatchObject({ type: 'adoption_done', adoptedSections: ['定位'] });
    // The summary saw the opinions as reviewers A, B, C, never model names.
    const summary = JSON.parse(requests.find(r => r.phase === 'fusion_summary')!.input);
    expect(summary.decisions[0].views.map((v: { reviewer: string }) => v.reviewer)).toEqual(['A', 'B', 'C']);
    expect(requests.find(r => r.phase === 'fusion_summary')!.input).not.toContain(ids.reviewers[0]);
    expect((await t.flow.continue(String(db.review!.reviewId))).calls).toEqual([]);
  });

  it('freezes the profile language at start: every phase writes for the user in it, even after the setting changes', async () => {
    const t = setup(call => call.phase === 'fusion_summary' ? revision('新目标') : opinion('major'));
    profile.replyLanguage = 'en';
    const started = await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    expect(started.config).toMatchObject({ replyLocale: 'en' });
    await t.runAll();
    profile.replyLanguage = 'zh-Hant';
    await t.runAll();
    const reviewer = reviewLanguageRule('en', 'reviewer'), summary = reviewLanguageRule('en', 'summary');
    expect(reviewer).toContain('the user set their language to English.');
    expect(requests.filter(r => r.phase === 'fusion_review').map(r => r.instructions!.endsWith(reviewer))).toEqual([true, true, true]);
    expect(requests.find(r => r.phase === 'fusion_summary')!.instructions!.endsWith(summary)).toBe(true);
    expect(summary).toContain('The revised report keeps the language it is written in');
  });

  it('a review started before the setting (no language in its config) sends no language rule', () => {
    const context = { report: original, materials: {}, sections, maxCharacters: 12000 };
    expect(reviewerRequest({ reviewer: 'review', summary: 'summarize', rubric: 'rubric' }, context).instructions).not.toContain('Language (host rule)');
    expect(reviewLocale({ estimateUsd: '1' })).toEqual({});
    expect(reviewLocale({ replyLocale: 'fr' })).toEqual({});
    expect(reviewLocale({ replyLocale: 'zh-Hant' })).toEqual({ replyLocale: 'zh-Hant' });
  });

  it('with a split over a key decision: a debate round where each reviewer sees the others, then one summary', async () => {
    const t = setup(call => call.phase === 'fusion_summary' ? revision('新目标')
      : db.review!.round === 2 ? opinion('major', 'change', othersOf(call.modelId))
      : opinion('major', call.modelId === ids.reviewers[0] ? 'change' : 'keep'));
    await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    await t.runAll();
    const debate = await t.runAll();
    expect(db.review).toMatchObject({ round: 2, phase: 'review' });
    expect(debate.calls).toHaveLength(3);
    const toB = JSON.parse(requests.filter(r => r.phase === 'fusion_review')[4]!.input);
    expect(toB.mine).not.toBeNull();
    expect(toB.others.map((o: { reviewer: string }) => o.reviewer)).toEqual(['A', 'C']);
    await t.runAll();
    expect(db.review).toMatchObject({ round: 2, phase: 'summary' });
    expect((await t.flow.continue(String(db.review!.reviewId))).review).toMatchObject({ state: 'completed',
      outcome: { kind: 'revised', debated: true } });
    // Later groups are admitted with the output caps frozen at start, not the current settings.
    expect(caps.every(c => c.opinion === 1000 && c.summary === 2000)).toBe(true);
    // Progress events: derived from the record only, seats instead of model names, summaries clipped.
    const { events, ended } = await t.flow.events(String(db.review!.reviewId));
    expect(ended).toBe(false); // still waiting for the user's per-section choice
    const types = events.map(e => e.type);
    expect(types[0]).toBe('review_started');
    expect(types.filter(type => type === 'decision')).toHaveLength(24);
    expect(events.filter(e => e.type === 'disagreement').map(e => e.decision)).toEqual(['positioning', 'audience', 'platform', 'monetization']);
    expect(types.indexOf('disagreement')).toBeLessThan(types.indexOf('response'));
    expect(types.indexOf('response')).toBeLessThan(types.indexOf('summary_started'));
    expect(types.slice(-3)).toEqual(['adjudication', 'revision_ready_for_choice', 'review_ended']);
    expect(events.find(e => e.type === 'revision_ready_for_choice')).toMatchObject({ changedSectionTitles: ['定位'], changedSections: 1 });
    expect(events.find(e => e.type === 'response')).toMatchObject({ decision: 'positioning' });
    expect(events.filter(e => e.type === 'response')).toHaveLength(3 * 2 * 4);
    expect(events.find(e => e.type === 'issue')!.fix).toBeTruthy();
    expect(JSON.stringify(events)).not.toContain(ids.reviewers[0]);
    expect(new Set(events.map(e => e.id)).size).toBe(events.length);
    // The owner's full record: complete reasoning per seat and the rulings by section, no model names.
    const detail = await t.flow.detail(String(db.review!.reviewId));
    expect(detail.seats.map(seat => [seat.seat, seat.rounds.map(r => r.status)])).toEqual([['A', ['usable', 'usable']],
      ['B', ['usable', 'usable']], ['C', ['usable', 'usable']]]);
    expect(detail.seats[1]!.rounds[0]!.issues![0]!.suggestion).toBe('写清楚给上班族的具体好处，例如下班三十分钟就能做好一顿饭');
    expect(detail.awaitingChoice).toBe(true);
    expect(detail.summary.sections).toEqual([expect.objectContaining({ section: '定位', changed: true, original: '原定位', revised: '新目标',
      fields: [{ stepId: 's1', fieldId: 'goal', before: '旧目标', after: '新目标' }], linkedSections: [],
      rulings: [expect.objectContaining({ opinion: '定位要写清人群', fix: '点明给上班族省时间', reviewers: ['A', 'B'] })] })]);
    expect(JSON.stringify(detail)).not.toContain(ids.reviewers[0]);
    // The whole reviewed report by chapter, from the frozen version, for the result page.
    expect(detail.chapters).toEqual([{ section: '定位', body: '原定位' }, { section: '结语', body: '原结语' }]);
    expect(detail.preamble).toBe('');
    // Stable: reading again gives the same ids in the same order.
    expect((await t.flow.events(String(db.review!.reviewId))).events.map(e => e.id)).toEqual(events.map(e => e.id));
  });

  it('judges a debate answer unusable unless it answers every other reviewer on every disputed decision exactly once', async () => {
    const t = setup(call => call.phase === 'fusion_summary' ? revision('新目标')
      : db.review!.round === 2 ? (call.modelId === ids.reviewers[1] ? opinion('major', 'change', ['A']) // misses C
        : call.modelId === ids.reviewers[2] ? opinion('major', 'change', ['A', 'B', 'C']) // answers itself
        : opinion('major', 'change', othersOf(call.modelId)))
      : opinion('major', call.modelId === ids.reviewers[0] ? 'change' : 'keep'));
    await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    await t.runAll(); await t.runAll();
    const second = db.calls.filter(c => (db.review!.steps as Array<{ groupId: string; round: number }>).find(s => s.groupId === c.groupId)?.round === 2
      && c.phase === 'fusion_review');
    expect(second.map(c => c.verdict)).toEqual(['usable', 'format_invalid', 'format_invalid']);
    // The debate request names exactly the pairs to answer.
    const toB = JSON.parse(requests.filter(r => r.phase === 'fusion_review')[4]!.input);
    expect(toB.respondTo).toHaveLength(2 * 4);
  });

  it('adoption: every changed section decided, wording-only needs a confirmation, keeping all calls no R14, once per review', async () => {
    const t = setup(call => call.phase === 'fusion_summary' ? JSON.stringify({ adjudication: [], body: '## 定位\n原定位。\n## 结语\n新结语',
      steps: [{ stepId: 's1', fields: [{ fieldId: 'goal', value: '旧目标', changed: false }] }],
      changeNotes: [{ section: '定位', wordingOnly: true, note: '标点', fields: [] }, { section: '结语', wordingOnly: true, note: '润色', fields: [] }] })
      : opinion('major'));
    await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    await t.runAll(); await t.runAll(); await t.flow.continue(String(db.review!.reviewId));
    const reviewId = String(db.review!.reviewId);
    await expect(t.flow.adopt({ reviewId, requestId: randomUUID(), choices: [{ section: '定位', use: 'original' }] }))
      .rejects.toThrow('FUSION_ADOPTION_INCOMPLETE');
    await expect(t.flow.adopt({ reviewId, requestId: randomUUID(), choices: [{ section: '定位', use: 'revised' }, { section: '结语', use: 'original' }] }))
      .rejects.toThrow('FUSION_ADOPTION_CONFIRM_REQUIRED');
    await expect(t.flow.adopt({ reviewId, requestId: randomUUID(), choices: [{ section: '定位', use: 'original' }, { section: '定位', use: 'original' }] }))
      .rejects.toThrow('FUSION_ADOPTION_INVALID');
    const requestId = randomUUID();
    const kept = await t.flow.adopt({ reviewId, requestId, choices: [{ section: '定位', use: 'original' }, { section: '结语', use: 'original' }] });
    expect(kept).toEqual({ state: 'recorded', versionId: null, adopted: [], kept: ['定位', '结语'] });
    expect(t.proposals).toEqual([]);
    expect(await t.flow.adopt({ reviewId, requestId, choices: [{ section: '定位', use: 'original' }, { section: '结语', use: 'original' }] })).toEqual(kept);
    await expect(t.flow.adopt({ reviewId, requestId: randomUUID(), choices: [] })).rejects.toThrow('FUSION_REVIEW_ADOPTED');
    expect(db.review!.adoption).toMatchObject({ requestId, kept: ['定位', '结语'], revisionId: null });
  });

  it('adoption: a confirmation reserves the choice before R14 applies, so a concurrent request cannot record something else', async () => {
    const t = setup(call => call.phase === 'fusion_summary' ? revision('新目标') : opinion('major'));
    await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    await t.runAll(); await t.runAll(); await t.flow.continue(String(db.review!.reviewId));
    const reviewId = String(db.review!.reviewId);
    const first = { reviewId, requestId: randomUUID(), choices: [{ section: '定位', use: 'revised' as const }] };
    const order: string[] = [];
    const record = db.review!;
    const realApply = t.applied.push.bind(t.applied);
    t.applied.push = (...items: unknown[]) => { order.push(`apply:${(record.adoption as { state?: string } | null)?.state}`); return realApply(...items); };
    await t.flow.confirmAdoption({ ...first, expectedDiffHash: 'f'.repeat(64), decision: 'apply' });
    expect(order).toEqual(['apply:reserved']);
    await expect(t.flow.adopt({ reviewId, requestId: randomUUID(), choices: [{ section: '定位', use: 'original' }] }))
      .rejects.toThrow('FUSION_REVIEW_ADOPTED');
  });

  it('a reservation that R14 refuses for good is finished as refused, so the review stops waiting', async () => {
    const t = setup(call => call.phase === 'fusion_summary' ? revision('新目标') : opinion('major'));
    await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    await t.runAll(); await t.runAll(); await t.flow.continue(String(db.review!.reviewId));
    const reviewId = String(db.review!.reviewId);
    applyRefusal.value = 'REPORT_REVISION_STALE';
    const confirm = { reviewId, requestId: randomUUID(), choices: [{ section: '定位', use: 'revised' as const }],
      expectedDiffHash: 'f'.repeat(64), decision: 'apply' as const };
    await expect(t.flow.confirmAdoption(confirm)).rejects.toThrow('REPORT_REVISION_STALE');
    applyRefusal.value = '';
    expect(db.review!.adoption).toMatchObject({ state: 'recorded', decision: 'refused', refusal: 'REPORT_REVISION_STALE', adopted: [] });
    // A retry after a lost error response gets the same refusal, never an apparent success with everything kept.
    await expect(t.flow.confirmAdoption(confirm)).rejects.toThrow('REPORT_REVISION_STALE');
    await expect(t.flow.adopt(confirm)).rejects.toThrow('REPORT_REVISION_STALE');
  });

  it('a proposal decided through the R14 route first finishes the reservation instead of blocking it forever', async () => {
    const t = setup(call => call.phase === 'fusion_summary' ? revision('新目标') : opinion('major'));
    await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    await t.runAll(); await t.runAll(); await t.flow.continue(String(db.review!.reviewId));
    applyRefusal.value = 'REPORT_REVISION_DECIDED';
    await expect(t.flow.confirmAdoption({ reviewId: String(db.review!.reviewId), requestId: randomUUID(),
      choices: [{ section: '定位', use: 'revised' }], expectedDiffHash: 'f'.repeat(64), decision: 'apply' })).rejects.toThrow('REPORT_REVISION_DECIDED');
    applyRefusal.value = '';
    expect(db.review!.adoption).toMatchObject({ state: 'recorded', decision: 'refused', refusal: 'REPORT_REVISION_DECIDED' });
  });

  it('a retry of a reserved confirmation cannot switch its decision', async () => {
    const t = setup(call => call.phase === 'fusion_summary' ? revision('新目标') : opinion('major'));
    await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    await t.runAll(); await t.runAll(); await t.flow.continue(String(db.review!.reviewId));
    const reviewId = String(db.review!.reviewId);
    const confirm = { reviewId, requestId: randomUUID(), choices: [{ section: '定位', use: 'revised' as const }], expectedDiffHash: 'f'.repeat(64) };
    applyRefusal.value = 'REPORT_UNAVAILABLE';
    await expect(t.flow.confirmAdoption({ ...confirm, decision: 'apply' })).rejects.toThrow('REPORT_UNAVAILABLE');
    applyRefusal.value = '';
    expect(db.review!.adoption).toMatchObject({ state: 'reserved', decision: 'apply' });
    await expect(t.flow.confirmAdoption({ ...confirm, decision: 'decline' })).rejects.toThrow('FUSION_REVIEW_ADOPTED');
    // Different choices (even an extra, irrelevant confirmation) are refused before any R14 call.
    await expect(t.flow.confirmAdoption({ ...confirm, choices: [{ section: '定位', use: 'revised', confirmedNoFactChange: true }],
      decision: 'apply' })).rejects.toThrow('FUSION_REVIEW_ADOPTED');
    expect(t.applied).toEqual([]);
    expect(t.declined).toEqual([]);
    expect(await t.flow.confirmAdoption({ ...confirm, decision: 'apply' })).toMatchObject({ state: 'recorded', adopted: ['定位'] });
    expect((await t.flow.detail(reviewId)).awaitingChoice).toBe(false);
  });

  it('only the confirmation whose exact reservation was stored makes the R14 decision', async () => {
    const t = setup(call => call.phase === 'fusion_summary' ? revision('新目标') : opinion('major'));
    await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    await t.runAll(); await t.runAll(); await t.flow.continue(String(db.review!.reviewId));
    const reviewId = String(db.review!.reviewId), requestId = randomUUID();
    const choices = [{ section: '定位', use: 'revised' as const }];
    raceReservation.value = { state: 'reserved', requestId, decision: 'decline', choices, at: clock.next() };
    await expect(t.flow.confirmAdoption({ reviewId, requestId, choices, expectedDiffHash: 'f'.repeat(64), decision: 'apply' }))
      .rejects.toThrow('FUSION_REVIEW_ADOPTED');
    expect(t.applied).toEqual([]);
  });

  it('trims the opinions a summary carries until its serialized request fits the byte cap', async () => {
    const long = '很长的理由'.repeat(390);
    const big = JSON.stringify({ decisions: DECISIONS.map(decision => ({ decision, strongestCase: long, strongestAlternative: long,
      verdict: 'keep' as const, basis: long })), issues: Array.from({ length: 50 }, () => ({ location: '定位', perspective: '目标受众',
      problem: long, suggestion: '改成' + long.slice(2), severity: 'minor' })) });
    const t = setup(call => call.phase === 'fusion_summary' ? revision('新目标') : big);
    await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    await t.runAll(); await t.runAll();
    const summary = requests.find(r => r.phase === 'fusion_summary')!;
    const input = JSON.parse(summary.input);
    expect(input.decisions[0].views).toHaveLength(3);
    expect(input.issues).toEqual([]);
    expect(input.decisions[0].views[0].strongestCase).toBeUndefined();
  });

  it('a partial panel never ends as no change: one usable reviewer that finds nothing still goes to the summary', async () => {
    const t = setup(call => call.phase === 'fusion_summary' ? revision('新目标') : call.modelId === ids.reviewers[0] ? opinion(null) : null);
    await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    await t.runAll();
    expect((await t.runAll()).calls.map(c => c.modelId)).toEqual([ids.summary]);
  });

  it('adoption: sections sharing a field are chosen together, and the merged text keeps the original for kept sections', async () => {
    const t = setup(call => call.phase === 'fusion_summary' ? JSON.stringify({ adjudication: [], body: '## 定位\n新定位\n## 结语\n新结语',
      steps: [{ stepId: 's1', fields: [{ fieldId: 'goal', value: '新目标', changed: true }] }],
      changeNotes: [{ section: '定位', wordingOnly: false, note: 'a', fields: [{ stepId: 's1', fieldId: 'goal' }] },
        { section: '结语', wordingOnly: false, note: 'b', fields: [{ stepId: 's1', fieldId: 'goal' }] }] }) : opinion('major'));
    await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    await t.runAll(); await t.runAll(); await t.flow.continue(String(db.review!.reviewId));
    const reviewId = String(db.review!.reviewId);
    await expect(t.flow.adopt({ reviewId, requestId: randomUUID(), choices: [{ section: '定位', use: 'revised' }, { section: '结语', use: 'original' }] }))
      .rejects.toThrow('FUSION_ADOPTION_LINKED');
    const detail = await t.flow.detail(reviewId);
    expect(detail.summary.sections.map(s => [s.section, s.linkedSections])).toEqual([['定位', ['结语']], ['结语', ['定位']]]);
  });

  it('shows judged results before financial settlement, and the usable summary attempt after a retry', async () => {
    const t = setup(call => call.phase === 'fusion_summary' ? revision('新目标') : opinion('major'));
    await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    await t.runAll(); await t.runAll();
    await t.flow.continue(String(db.review!.reviewId));
    for (const call of db.calls) { call.settled = false; delete call.settledAt; }
    // An earlier summary attempt that expired before dispatch, listed first.
    const usable = db.calls.find(c => c.phase === 'fusion_summary')!;
    db.calls.unshift({ ...usable, callId: randomUUID(), dispatched: false, verdict: 'no_delivery', settled: true, settledAt: clock.next() });
    const { events } = await t.flow.events(String(db.review!.reviewId));
    expect(events.filter(e => e.type === 'decision')).toHaveLength(12);
    expect(events.filter(e => e.type === 'adjudication')).toHaveLength(1);
    expect(events.map(e => e.type)).toContain('revision_ready_for_choice');
  });

  it('keeps the event stream open while a saved body still awaits its verdict after a stop', async () => {
    const t = setup(() => opinion('major'));
    await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    await t.flow.continue(String(db.review!.reviewId));
    db.calls[0]!.dispatched = true;
    db.review!.endedAt = clock.next(); db.review!.state = 'stopped';
    expect((await t.flow.events(String(db.review!.reviewId))).ended).toBe(false);
    db.calls[0]!.verdict = 'no_delivery';
    expect((await t.flow.events(String(db.review!.reviewId))).ended).toBe(false); // judged, but no time for its event yet
    db.calls[0]!.settledAt = clock.next();
    expect((await t.flow.events(String(db.review!.reviewId))).ended).toBe(true);
  });

  it('ends at once when every reviewer keeps every decision and finds nothing; never proposes', async () => {
    const t = setup(() => opinion(null));
    await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    await t.runAll();
    expect((await t.flow.continue(String(db.review!.reviewId))).review).toMatchObject({ state: 'completed', outcome: { kind: 'no_change' } });
    expect(t.proposals).toEqual([]);
    const { events, ended } = await t.flow.events(String(db.review!.reviewId));
    expect(events.some(e => e.type === 'revision_ready_for_choice')).toBe(false);
    expect(ended).toBe(true);
  });

  it('ends incomplete without a summary when no reviewer gave a usable opinion', async () => {
    const t = setup(call => call.modelId === ids.reviewers[0] ? 'not json' : null);
    await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    await t.runAll();
    expect((await t.flow.continue(String(db.review!.reviewId))).review).toMatchObject({ state: 'incomplete', outcome: { kind: 'no_opinions' } });
    expect(db.calls.some(c => c.phase === 'fusion_summary')).toBe(false);
  });

  it('ends revision_failed when the summary fails the host check, and charges it nothing', async () => {
    const t = setup(call => call.phase === 'fusion_summary' ? JSON.stringify({ adjudication: [], body: '## 定位\nx', steps: [], changeNotes: [] })
      : opinion('major'));
    await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    await t.runAll(); await t.runAll();
    expect(db.calls.find(c => c.phase === 'fusion_summary')?.verdict).toBe('revision_invalid');
    expect((await t.flow.continue(String(db.review!.reviewId))).review).toMatchObject({ state: 'revision_failed' });
    expect(t.proposals).toEqual([]);
  });

  it('a summary that changes no section ends as no change (refunded, 0294), never as a revision to choose and pay for', async () => {
    const t = setup(call => call.phase === 'fusion_summary' ? JSON.stringify({ adjudication: [], body: original,
      steps: [{ stepId: 's1', fields: [{ fieldId: 'goal', value: '旧目标', changed: false }] }], changeNotes: [] }) : opinion('major'));
    await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    await t.runAll(); await t.runAll();
    expect(db.calls.find(c => c.phase === 'fusion_summary')?.verdict).toBe('usable');
    expect((await t.flow.continue(String(db.review!.reviewId))).review).toMatchObject({ state: 'completed', outcome: { kind: 'no_change' } });
    expect(t.proposals).toEqual([]);
    const { events, ended } = await t.flow.events(String(db.review!.reviewId));
    expect(events.some(e => e.type === 'revision_ready_for_choice')).toBe(false);
    expect(ended).toBe(true);
  });

  it('ends revision_failed on a cut-off summary (no closing JSON), and charges it nothing', async () => {
    const t = setup(call => call.phase === 'fusion_summary' ? revision('新目标').slice(0, -40) : opinion('major'));
    await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    await t.runAll(); await t.runAll();
    expect(db.calls.find(c => c.phase === 'fusion_summary')?.verdict).toBe('revision_invalid');
    expect((await t.flow.continue(String(db.review!.reviewId))).review).toMatchObject({ state: 'revision_failed' });
    expect(t.proposals).toEqual([]);
  });

  it('REPORT-VISUAL: the summary never sees the strategy data block; a no-op note about it does not fail a good revision (staging 10-19)', async () => {
    const block = '```graylum-report-data\n{"v":1,"field":"summary","value":"原数据"}\n```';
    sourceBody.value = `${original}\n\n${block}`;
    try {
      // The model still edits a data block of its own and notes the last section, whose text it left as it was.
      const t = setup(call => call.phase === 'fusion_summary' ? JSON.stringify({ ...JSON.parse(revision('新目标')),
        body: '## 定位\n新目标\n## 结语\n原结语\n\n```graylum-report-data\n{"v":1,"field":"summary","value":"改过的数据"}\n```',
        changeNotes: [...JSON.parse(revision('新目标')).changeNotes, { section: '结语', wordingOnly: true, note: '数据块同步修改', fields: [] }] })
        : opinion('major'));
      await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
      await t.runAll(); await t.runAll();
      const summary = JSON.parse(requests.find(r => r.phase === 'fusion_summary')!.input);
      expect(summary.report).toBe(original);
      expect(db.calls.find(c => c.phase === 'fusion_summary')?.verdict).toBe('usable');
      expect((await t.flow.continue(String(db.review!.reviewId))).review).toMatchObject({ state: 'completed',
        outcome: { kind: 'revised', awaitingChoice: true } });
      // Only the section whose text changed is offered; the original data block goes back unchanged.
      const detail = await t.flow.detail(String(db.review!.reviewId));
      expect(detail.summary.sections.filter(s => s.changed).map(s => s.section)).toEqual(['定位']);
      await t.flow.adopt({ reviewId: String(db.review!.reviewId), requestId: '00000000-0000-4000-8000-0000000000f2',
        choices: [{ section: '定位', use: 'revised' }] });
      expect(t.proposals[0]).toEqual(expect.objectContaining({ body: `## 定位\n新目标\n## 结语\n原结语\n\n${block}` }));
    } finally { sourceBody.value = null; }
  });

  it('tells the summary model the exact length limit and the verbatim-copy rule the host check enforces (staging runs)', () => {
    const request = summaryRequest({ reviewer: 'r', summary: 's', rubric: 'b' },
      { report: original, materials: {}, sections, maxCharacters: 12000 }, [], [{ stepId: 's1', fieldIds: ['goal'] }], { s1: { goal: '旧目标' } });
    expect(request.instructions).toContain('不能超过 12000 个字符');
    expect(request.instructions).toContain('逐字照抄原文');
    expect(request.instructions).toContain('不要提到你是哪个模型');
  });

  it('a report too large for one call does not fit; a normal report does (the check the jury makes before anything is sent)', async () => {
    const t = setup(() => opinion('major'));
    const started = await t.flow.start({ requestId: randomUUID(), draftId: randomUUID(), sourceVersionId: randomUUID() });
    const core = reviewCore(admin, randomUUID());
    const skill = { reviewer: 'review', summary: 'summarize', rubric: 'rubric' };
    const view = (await t.flow.read(String(started.reviewId)));
    expect(core.fitsWhenSent(view as never, await core.readSource(String(started.reviewId)), skill as never)).toBe(true);
    // Escaped size counts: 100k quotes become 400k bytes once nested in the request JSON.
    sourceBody.value = `## 定位\n${'"'.repeat(100_000)}\n## 结语\n原结语`;
    try {
      expect(core.fitsWhenSent(view as never, await core.readSource(String(started.reviewId)), skill as never)).toBe(false);
    } finally { sourceBody.value = null; }
  });

  it('offers no stop or end once started (Owner 2026-10-17)', () => {
    expect('stop' in setup(() => opinion('major')).flow || 'end' in setup(() => opinion('major')).flow).toBe(false);
  });
});
