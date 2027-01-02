/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { afterReportPricing as pricing, positionAndWorkSql as work, replay } from '../platform-position/replay.mjs';

// Restore current grants and goal session guards after the upstream handoff chain. Older files
// revoke opened entry points and overwrite turn_open and content erasure definitions.
const withCalendar = sql => sql + '\n' + replay(['schedule_simulation', 'workspace_results', 'day_workspace', 'workspace_position',
  'open_workspace_grants', 'goal_coach', 'growth_review_advice']);
export const positionAndWorkSql = () => withCalendar(work());
export const afterReportPricing = () => withCalendar(pricing());
