/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { firstPlanDates, firstPlanTopics } from '../../shared/firstPlanDates';
import { goalsAcceptInput, localDate, slotsSaveInput, type GrowthSummary } from '../../shared/growth';

const fields = ['goal', 'niche', 'audience', 'platform', 'benchmark', 'resources', 'assets'] as const;
type Phase = 'interview' | 'diagnosis' | 'positioning' | 'quote' | 'report' | 'final' | 'plan' | 'done';
const action = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('answer'), field: z.enum(fields), text: z.string().trim().min(1).max(300) }).strict(),
  z.object({ kind: z.literal('next') }).strict(),
  z.object({ kind: z.literal('generate'), acceptedCredits: z.number().int().positive() }).strict(),
  z.object({ kind: z.literal('finalize'), versionId: z.string().uuid() }).strict(),
  z.object({ kind: z.literal('goal'), input: goalsAcceptInput }).strict(),
  z.object({ kind: z.literal('plan'), input: slotsSaveInput }).strict(),
]);
export const trialInput = z.object({ revision: z.number().int().nonnegative(), action }).strict();
export type TrialInput = z.infer<typeof trialInput>;
type Offer = { priceCredits: number | null; dailyRemaining?: number | null };
type Facts = Pick<GrowthSummary, 'businessId' | 'asOf' | 'stage' | 'goals' | 'slots'>;
export type Trial = {
  revision: number;
  phase: Phase;
  answers: Partial<Record<typeof fields[number], string>>;
  report: { id: string; cost: number; statement: string; sample: string } | null;
  stale: boolean;
  facts: Facts;
  lastRequest?: string;
};
const businessId = '10000000-1111-4111-8111-000000000005';
export const initialTrial = (asOf: string): Trial => ({
  revision: 0, phase: 'interview', answers: {}, report: null, stale: false,
  facts: { businessId, asOf, stage: null, goals: [], slots: [] },
});
const timeZone = 'America/Los_Angeles';
const directions = ['客户常问', '过程拆解', '使用场景', '常见误区'];
const conflict = (): never => { throw new Error('TRIAL_CONFLICT'); };

export function advanceTrial(previous: Trial, input: TrialInput, paid: boolean, offer: Offer, now: string): Trial {
  const { action } = input;
  const key = JSON.stringify(trialInput.parse(input));
  if (previous.lastRequest === key) return previous;
  if (previous.revision !== input.revision) return conflict();
  const state = structuredClone(previous);
  const { answers, phase, facts, report } = state;
  switch (action.kind) {
    case 'answer':
      if (facts.stage || (action.field === 'platform' && action.text !== 'Instagram')) return conflict();
      if (answers[action.field] === action.text) return previous;
      answers[action.field] = action.text;
      state.phase = 'interview';
      state.stale = !!report;
      break;
    case 'next':
      if (!fields.every(field => answers[field])) return conflict();
      if (phase === 'interview') state.phase = 'diagnosis';
      else if (phase === 'diagnosis') state.phase = 'positioning';
      else if (phase === 'positioning') state.phase = 'quote';
      else return conflict();
      break;
    case 'generate':
      if (phase !== 'quote') return conflict();
      if (offer.priceCredits !== action.acceptedCredits) throw new Error('REPORT_PRICE_CHANGED');
      if (!paid && offer.dailyRemaining === 0) throw new Error('REPORT_DAILY_LIMIT');
      state.report = { id: randomUUID(), cost: action.acceptedCredits,
        statement: '在 Instagram 给' + answers.audience + '介绍' + answers.niche + '。',
        sample: '第一次了解' + answers.niche!.slice(0, 65) + '，先问清这三个问题' };
      state.phase = 'report';
      state.stale = false;
      break;
    case 'finalize':
      if (!paid || phase !== 'report' || !report || report.id !== action.versionId || state.stale) return conflict();
      state.phase = 'final';
      facts.asOf = now;
      break;
    case 'goal': {
      const { stage, goals, businessId: brand } = action.input;
      const goal = goals[0];
      if (!paid || phase !== 'final' || state.stale || !report || facts.stage || brand !== businessId ||
          stage.number !== 1 || stage.expectedRevision !== 0 || stage.timeZone !== timeZone ||
          stage.startsOn !== localDate(now, timeZone) || !goal || goals.length !== 1 || goal.expectedVersion !== 0 ||
          goal.platform !== 'instagram' || goal.positioningVersionId !== report.id || !goal.weeks.some(v => v > 0)) return conflict();
      facts.stage = { id: randomUUID(), number: 1, revision: 1, planRevision: 0, startsOn: stage.startsOn, timeZone };
      facts.goals = [{ id: randomUUID(), platform: goal.platform, weeks: goal.weeks, source: goal.source,
        positioningVersionId: report.id, confirmedAt: now, version: 1 }];
      facts.asOf = now;
      state.phase = 'plan';
      break;
    }
    case 'plan': {
      const { stageId, expectedPlanRevision, changes } = action.input;
      const { stage } = facts;
      if (!paid || !report || state.stale || phase !== 'plan' || !stage || action.input.businessId !== businessId ||
          stage.id !== stageId || stage.planRevision !== expectedPlanRevision ||
          facts.goals[0]?.positioningVersionId !== report.id) return conflict();
      const dates = firstPlanDates(stage.startsOn, localDate(now, timeZone));
      if (!dates.length || changes.length !== dates.length) return conflict();
      const expected = firstPlanTopics(stage.startsOn, dates, directions, report.sample);
      facts.slots = changes.map((change, i) => {
        if (change.op !== 'add' || change.slot.platforms.length !== 1 || change.slot.platforms[0] !== 'instagram' ||
            change.slot.plannedOn !== dates[i] ||
            change.slot.title !== expected[i]!.title ||
            change.slot.direction !== expected[i]!.direction) return conflict();
        return { id: change.slotId, revision: 1, state: 'open', workItemId: null, ...change.slot };
      });
      stage.planRevision++;
      facts.asOf = now;
      state.phase = 'done';
    }
  }
  state.lastRequest = key;
  state.revision++;
  return state;
}

export function trialView(state: Trial, paid: boolean, asOf: string) {
  const { revision, phase, answers, report, stale, facts } = state;
  const unlocked = paid && report && !stale;
  // Never send the last command, hidden plan, or instructions for making the example to a free account.
  return {
    revision, phase, answers, report, stale, paid, timeZone,
    strategy: unlocked ? { directions, method: '先回答客户的问题，再记录过程。每条只试一个变化。' } : null,
    facts: unlocked && ['final', 'plan', 'done'].includes(phase) ? { ...facts, asOf } : null,
  };
}
