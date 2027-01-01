/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { afterReportPricing as pricing, positionAndWorkSql as work, replay } from '../platform-position/replay.mjs';

// Restore confirmation and receipt guards last, after the entire upstream handoff chain. The older files
// revoke the opened entry points again, so the exact grants always finish the replay.
const withCalendar = sql => sql + '\n' + replay(['schedule_simulation', 'workspace_results', 'day_workspace', 'workspace_position',
  'open_workspace_grants']);
export const positionAndWorkSql = () => withCalendar(work());
export const afterReportPricing = () => withCalendar(pricing());
