/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { platformActual } from './actuals';
import { addDays, STAGE_DAYS, stageWeek } from './calendar';
import type { GrowthSummary } from './contract';
import { goalProgress, type GoalWeeks, type GoalProgress } from './goals';
import { lessonGrade, lessonInUse } from './lessons';
import { GROWTH_PLATFORMS, type GrowthPlatform } from './platforms';
import { countPublished } from './publications';

/** Why the coach may not conclude something. A page or a prompt shows these instead of filling the gap with a guess. */
export type CoachUnknown = 'no_stage' | 'stage_not_started' | 'stage_over' | 'no_goal' | 'not_connected' | 'never_read' | 'numbers_incomplete'
  | 'publish_unconfirmed' | 'plan_unconfirmed';
const SLOTS = 12, LESSONS = 20, TRIES = 12;
/** The summary carries this many publications at most (GROWTH_LOOP_CONTRACT.md section 3); a full list may have older ones behind it. */
const PUBLICATIONS = 200;

/**
 * What the coach is told about the account (Owner 2026-12-25: it has to see the whole picture). Built from the same summary the pages
 * read, by code only: progress, dates and counts are computed here and the model never has to add anything up. Text written by the user
 * stays in its own fields and is data, never an instruction. Bounded: long lists are cut and `omitted` says how much was left out.
 */
export function coachFacts(summary: GrowthSummary, scope: GrowthPlatform | 'all' = 'all', currentWorkId?: string) {
  const { stage, today } = summary;
  const inScope = (platform: GrowthPlatform | null) => scope === 'all' || platform === null || platform === scope;
  const unknown: { code: CoachUnknown; platform: GrowthPlatform | null }[] = [];
  let progress: GoalProgress | null = null;
  if (!stage) unknown.push({ code: 'no_stage', platform: null });
  else {
    const last = addDays(stage.startsOn, STAGE_DAYS - 1), week = stageWeek(stage.startsOn, today);
    if (today < stage.startsOn) unknown.push({ code: 'stage_not_started', platform: null });
    else if (week === null) unknown.push({ code: 'stage_over', platform: null });
    // Every platform of the goal, whatever is on screen: "reached" always means all of them.
    const goals = summary.goals.map(goal => ({ platform: goal.platform, weeks: goal.weeks as unknown as GoalWeeks }));
    progress = goalProgress(goals, goals.map(goal => platformActual(summary, goal.platform, stage.startsOn, last)));
    if (progress.state === 'no_goal') unknown.push({ code: 'no_goal', platform: null });
    for (const row of progress.platforms) {
      const connection = summary.connections.filter(one => one.platform === row.platform && one.status === 'connected');
      if (connection.length === 0) unknown.push({ code: 'not_connected', platform: row.platform });
      else if (connection.every(one => one.lastSuccessAt === null)) unknown.push({ code: 'never_read', platform: row.platform });
      else if (!platformActual(summary, row.platform, stage.startsOn, last).complete) unknown.push({ code: 'numbers_incomplete', platform: row.platform });
    }
  }
  const sent = summary.publications.filter(row => !row.simulated);
  for (const row of summary.waiting) if (row.on === null) unknown.push({ code: 'publish_unconfirmed', platform: row.platform });
  const slots = summary.slots.filter(slot => slot.state === 'open' || slot.state === 'taken')
    .filter(slot => scope === 'all' || slot.platforms.includes(scope)).sort((a, b) => a.plannedOn < b.plannedOn ? -1 : a.plannedOn > b.plannedOn ? 1 : 0);
  const done = new Set(sent.filter(row => row.state === 'published').map(row => `${row.workItemId}:${row.platform}`));
  // One work goes out per platform: published on TikTok says nothing about the X post that was planned with it.
  const left = (slot: GrowthSummary['slots'][number]) => slot.platforms.filter(platform => inScope(platform)
    && (slot.workItemId === null || !done.has(`${slot.workItemId}:${platform}`)));
  const atLeast = summary.publications.length >= PUBLICATIONS;
  // With older publications behind a full list, a work that is not in it may well be out already: said as unknown, never as late.
  const unsure = (slot: GrowthSummary['slots'][number]) => atLeast && slot.workItemId !== null;
  const open = slots.filter(slot => left(slot).length > 0), ahead = open.filter(slot => !unsure(slot));
  if (open.length > ahead.length) unknown.push({ code: 'plan_unconfirmed', platform: null });
  // Only advice the user accepted, and only lessons that count right now: a rejected or switched-off one must not come back.
  const tries = summary.tries.filter(row => !row.sourceDeleted && row.state === 'accepted' && inScope(row.platform));
  const lessons = summary.lessons.filter(row => !row.sourceDeleted && inScope(row.platform) && lessonInUse(row, row.choice));
  // Fill the normal budget with current targets and explicit choices first. Never cut those to meet the budget.
  const slotIds = new Set(slots.map(slot => slot.id));
  const workIds = new Set(slots.flatMap(slot => slot.workItemId ? [slot.workItemId] : []));
  if (currentWorkId) workIds.add(currentWorkId);
  const selectedTries = prioritize(tries, TRIES, row =>
    !!((row.targetSlotId && slotIds.has(row.targetSlotId)) || (row.targetWorkItemId && workIds.has(row.targetWorkItemId))));
  const selectedLessons = prioritize(lessons, LESSONS, row => row.choice === 'on');
  const testing = summary.lessons.filter(row => !row.sourceDeleted && inScope(row.platform) && row.choice === 'auto' && lessonGrade(row) === 'testing').length;
  return {
    asOf: summary.asOf, today, scope,
    // Keep platform activity comparable even without a goal or when the detailed slot list is trimmed.
    ...(scope === 'all' ? { platformActivity: GROWTH_PLATFORMS.flatMap(platform => {
      const accounts = summary.connections.filter(row => row.platform === platform);
      const connected = accounts.filter(row => row.status === 'connected');
      const publications = sent.filter(row => row.platform === platform);
      const remaining = ahead.filter(slot => left(slot).includes(platform));
      if (!accounts.length && !publications.length && !remaining.length && !summary.goals.some(row => row.platform === platform)) return [];
      return [{ platform, connections: accounts.length, connected: connected.length,
        neverRead: connected.filter(row => row.lastSuccessAt === null).length,
        published: { ...countPublished(publications), atLeast },
        late: remaining.filter(slot => slot.plannedOn < today).length,
        next7Days: remaining.filter(slot => slot.plannedOn >= today && slot.plannedOn < addDays(today, 7)).length }];
    }) } : {}),
    stage: stage && { number: stage.number, startsOn: stage.startsOn, endsOn: addDays(stage.startsOn, STAGE_DAYS - 1), week: stageWeek(stage.startsOn, today),
      timeZone: stage.timeZone },
    goal: progress && { state: progress.state, met: progress.met, total: progress.total, platforms: progress.platforms.map(row => ({ ...row,
      weeks: summary.goals.find(goal => goal.platform === row.platform)?.weeks ?? [] })) },
    plan: {
      late: ahead.filter(slot => slot.plannedOn < today).length,
      next7Days: ahead.filter(slot => slot.plannedOn >= today && slot.plannedOn < addDays(today, 7)).length,
      slots: ahead.slice(0, SLOTS).map(slot => ({ id: slot.id, plannedOn: slot.plannedOn, platforms: slot.platforms, unpublished: left(slot),
        direction: slot.direction, title: slot.title, state: slot.state, workItemId: slot.workItemId })),
    },
    published: { ...countPublished(sent.filter(row => inScope(row.platform))), atLeast },
    tries: selectedTries.map(({ id, platform, variable, change, metric, targetSlotId, targetWorkItemId, lessonId }) =>
      ({ id, platform, variable, change, metric, targetSlotId, targetWorkItemId, lessonId })),
    lessons: selectedLessons.map(row => ({ id: row.id, platform: row.platform, statement: row.statement, chosenByUser: row.choice === 'on',
      grade: lessonGrade(row), better: row.better, same: row.same, worse: row.worse })),
    lessonsStillTested: testing,
    unknown,
    omitted: { slots: Math.max(0, ahead.length - SLOTS),
      tries: tries.length - selectedTries.length, lessons: lessons.length - selectedLessons.length },
  };
}
export type CoachFacts = ReturnType<typeof coachFacts>;

function prioritize<T>(rows: T[], limit: number, keep: (row: T) => boolean) {
  const pinned = rows.filter(keep);
  return pinned.concat(rows.filter(row => !keep(row)).slice(0, Math.max(0, limit - pinned.length)));
}
