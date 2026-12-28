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

export const positionAndWorkSql = () => replay(['platform_position', 'work_audiences', 'work_versions'])
  + '\n' + read('packages/db/migrations/0599_plan_changes.sql') + '\n' + read('packages/db/migrations/0600_day_tasks.sql')
  + '\n' + read('packages/db/migrations/0602_schedule_drafts.sql');
// Restoring the opening grant also replays 0581, which contains an older turn_open.
export const afterReportPricing = () => replay(['work_versions']) + '\n' + read('packages/db/migrations/0599_plan_changes.sql') + '\n' + read('packages/db/migrations/0600_day_tasks.sql')
  + '\n' + read('packages/db/migrations/0602_schedule_drafts.sql');
