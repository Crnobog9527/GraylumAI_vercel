/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { readdirSync } from 'node:fs';
import { read } from '../runtime-view-perf/local-db.mjs';

// These migrations redefine the handoff and erasure functions. Resolve by name while numbers are provisional.
export function replay(names) {
  const files = readdirSync(new URL('../../migrations/', import.meta.url));
  return names.map(name => {
    const matches = files.filter(file => /^\d{4}_/.test(file) && file.slice(5) === name + '.sql');
    if (matches.length !== 1) throw new Error('Expected one migration for ' + name);
    return read('packages/db/migrations/' + matches[0]);
  }).join('\n');
}

// Restore the current goal entry and erasure guards after the earlier definitions.
export const reviewGuards = () => replay(['growth_review_guards']);
const afterWorkVersions = () => replay(['plan_changes', 'day_tasks', 'schedule_drafts', 'stage_transition', 'topic_reply_and_review_notice']) + '\n' + reviewGuards();
// platform_position also rewrites mentor_turn_prepare. Restore the operation index before comparing catalogs.
export const positionAndWorkSql = () => replay(['platform_position', 'work_audiences', 'work_versions'])
  + '\n' + afterWorkVersions() + '\n' + replay(['mentor_resume_evidence']);
// Restoring the opening grant also replays 0581, which contains an older turn_open.
export const afterReportPricing = () => replay(['work_versions']) + '\n' + afterWorkVersions();
