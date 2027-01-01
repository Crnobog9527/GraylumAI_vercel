/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { advanceTrial, initialTrial, trialInput, trialView, type TrialInput } from './flow';

const now = '2026-12-26T09:00:00Z';
const offer = { priceCredits: 1000 };
const submit = (action: TrialInput['action'], paid = false) =>
  state = advanceTrial(state, trialInput.parse({ revision: state.revision, action }), paid, offer, now);
let state = initialTrial(now);
function interview() {
  state = initialTrial(now);
  expect(() => submit({ kind: 'next' })).toThrow('TRIAL_CONFLICT');
  for (const field of ['goal','niche','audience','platform','benchmark','resources','assets'] as const)
    submit({ kind: 'answer', field, text: field === 'platform' ? 'Instagram' : field });
  for (let i = 0; i < 3; i++) submit({ kind: 'next' });
  return state;
}
const generate = { kind: 'generate' as const, acceptedCredits: 1000 };
it('refuses changed prices and daily exhaustion, replays one simulation, and invalidates an earlier diagnosis after edits', () => {
  const before = interview();
  const input = { revision: before.revision, action: generate };
  expect(() => advanceTrial(before, input, false, { priceCredits: 999 }, now)).toThrow('REPORT_PRICE_CHANGED');
  expect(() => advanceTrial(before, input, false, { ...offer, dailyRemaining: 0 }, now)).toThrow('REPORT_DAILY_LIMIT');
  const generated = submit(generate);
  expect(advanceTrial(generated, input, false, { priceCredits: null }, now)).toBe(generated);
  const free = trialView(state, false, now);
  expect(free).toMatchObject({ strategy: null, facts: null, report: { cost: 1000 } });
  expect(JSON.stringify(free)).not.toMatch(/lastRequest|客户常问|过程拆解/);
  const versionId = generated.report!.id;
  submit({ kind: 'answer', field: 'goal', text: 'changed' });
  expect(state.stale).toBe(true);
  expect(trialView(state, true, now).strategy).toBeNull();
  expect(() => submit({ kind: 'finalize', versionId }, true)).toThrow('TRIAL_CONFLICT');
});
it('requires paid status and the live version for both confirmations, keeps one goal after a failed plan and replays one save', () => {
  interview();
  const versionId = submit(generate).report!.id;
  const businessId = state.facts.businessId;
  const goal = { kind: 'goal' as const, input: { requestId: randomUUID(), businessId,
    stage: { number: 1, startsOn: '2026-12-26', timeZone: 'America/Los_Angeles', expectedRevision: 0 },
    goals: [{ platform: 'instagram' as const, weeks: [1200,1380,1620,1800], source: 'suggested' as const,
      positioningVersionId: versionId, expectedVersion: 0 }] } };
  expect(() => submit(goal, true)).toThrow();
  expect(() => submit({ kind: 'finalize', versionId })).toThrow();
  submit({ kind: 'finalize', versionId }, true);
  expect(() => submit(goal)).toThrow();
  expect(() => submit({ ...goal, input: { ...goal.input, businessId: randomUUID() } }, true)).toThrow();
  expect(() => submit({ ...goal, input: { ...goal.input, goals: [{ ...goal.input.goals[0]!, positioningVersionId: randomUUID() }] } }, true)).toThrow();
  const accepted = submit(goal, true);
  const directions = trialView(accepted, true, now).strategy!.directions;
  const titles = [accepted.report!.sample, '过程拆解 · 第一次尝试，先做哪一步？', '使用场景 · 两种常见做法，怎么选？',
    '常见误区 · 最容易在哪一步出错？', '客户常问 · 时间有限，哪些步骤不能省？', '过程拆解 · 同样的做法，为什么结果不同？'];
  const changes = Array.from({length:12}, (_, i) => ({ op: 'add' as const, slotId: randomUUID(),
    slot: { platforms: ['instagram' as const], title: titles[i] ?? null,
      direction: i < 6 ? directions[i % 4]! : null, plannedOn: new Date(Date.parse('2026-12-27') + 86400000 * (7*Math.floor(i/3)+2*(i%3))).toISOString().slice(0,10) } }));
  const plan = { kind: 'plan' as const, input: { requestId: randomUUID(), businessId, changes,
    stageId: accepted.facts.stage!.id, expectedPlanRevision: 0 } };
  expect(() => submit(plan)).toThrow();
  expect(() => submit({ ...plan, input: { ...plan.input, expectedPlanRevision: 1 } }, true)).toThrow();
  expect(state.facts.goals).toHaveLength(1);
  expect(state.facts.slots).toHaveLength(0);
  const later = '2027-01-02T09:00:00Z';
  const shortened = changes.slice(0, 9).map((change, i) => ({
    ...change, slot: { ...change.slot, ...(i >= 3 ? { title: null, direction: null } : {}), plannedOn: changes[i + 3]!.slot.plannedOn },
  }));
  expect(() => advanceTrial(accepted, { revision: accepted.revision, action: plan }, true, offer, later)).toThrow();
  expect(advanceTrial(accepted, { revision: accepted.revision, action: {
    ...plan, input: { ...plan.input, changes: shortened } } }, true, offer, later).facts.slots).toHaveLength(9);
  const wrong = structuredClone(plan);
  wrong.input.changes[1]!.slot.title = '换掉另一题';
  expect(() => submit(wrong, true)).toThrow('TRIAL_CONFLICT');
  const saved = submit(plan, true);
  expect(advanceTrial(saved, { revision: accepted.revision, action: plan }, true, offer, now)).toBe(saved);
  expect(saved.facts.slots).toHaveLength(12);
  expect(trialView(saved, false, now).facts).toBeNull();
  expect(() => submit({ ...plan, input: { ...plan.input, requestId: randomUUID() } }, true)).toThrow();
});
