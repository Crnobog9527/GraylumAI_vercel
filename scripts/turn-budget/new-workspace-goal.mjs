/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { activeGoal } from '../../packages/db/tests/goal-coach/active.mjs';
import { chatScenario } from './lib/chat.mjs';

// Scenarios share one database. Keep these populated fixtures after the existing empty-account
// probes so their data and cached plans cannot change those probes' lock measurements.
const goal = chatScenario(true);
export default {
  ...goal,
  name: 'new:chat-goal-active',
  tables: [...goal.tables, 'social_posts', 'social_metric_snapshots', 'growth_publications', 'growth_plan_slots',
    'opc_items', 'artifact_projects', 'growth_work_origins', 'growth_platform_versions'],
  setup: ({ client }) => activeGoal(client),
  run: ctx => goal.run({ ...ctx, call: async (name, args) => {
    const result = await ctx.call(name, args);
    if (name === 'growth_summary') {
      assert.equal(result.days.find(d => d.platform === 'tiktok').value, 7);
      assert.equal(result.slots.length, 2);
      assert.ok(result.slots.some(s => s.workItemId === ctx.state.item));
    }
    return result;
  } }),
};
