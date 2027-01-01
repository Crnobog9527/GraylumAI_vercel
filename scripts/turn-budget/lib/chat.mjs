/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { randomUUID } from 'node:crypto';
import { mentorActor, mentorFixtures } from './mentor.mjs';

export const chatScenario = goal => ({
  name: goal ? 'new:chat-goal' : 'new:chat-plain', path: 'new',
  tables: ['turns', 'turn_calls', 'session_messages', 'runtime_sessions', 'profiles', 'credit_transactions'],
  async setup({ client }) {
    await mentorFixtures(client);
    const { actor } = await mentorActor(client, { accountBound: false });
    const query = async (sql, args) => (await client.query(sql, args)).rows[0];
    const { item } = await query("select d7_test.artifacts($1)->>'workItem' item", [actor]);
    const { account, business } = await query(`select a.project_id account,a.business_id business from opc_accounts a
      join opc_items i on i.account_project_id=a.project_id where i.work_item_id=$1`, [item]);
    const { id } = goal
      ? await query("select goal_coach_session($1,$2,$3,'all',true) id", [actor, randomUUID(), business])
      : await query("select opc_account_chat_start($1,$2,$3)->>'sessionId' id", [actor, randomUUID(), account]);
    return { actor, id, business };
  },
  async run({ call, state: { actor, id, business } }) {
    if (goal) await call('growth_summary', [actor, business, null, true]);
    const policy = { q: 100, uTurnUsd: 0.01, billing: 'actual', overdraftCredits: 0, minCredits: 1,
      historyItems: 100, inputBytes: 1000, limits: { model: 1, paidTools: 0, freeTools: 0 },
      stopLoss: { limitUsd: 1000, p: 8, poolSize: 8, uFastUsd: 1, uBigUsd: 5 },
      ...(goal ? { goalCoach: { businessId: business, view: 'all' } } : {}) };
    const { turnId } = await call('turn_open', [actor, id, randomUUID(), 'chat', JSON.stringify(policy)]);
    await call('turn_call_begin', [actor, turnId, 1, 'model', randomUUID(), null, null, 'a'.repeat(64), null, 6, 0.01, 0.005, 0.00001, 1000, 100, true]);
    await call('turn_call_identity', [actor, turnId, 1, 'gen-1']);
    await call('turn_call_record', [actor, turnId, 1, 'ok', 0.001, 0.001, '{}', null, 'b'.repeat(64), 'body']);
    await call('turn_close', [actor, turnId, 'completed', JSON.stringify([
      { role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }]), true, false, null, null]);
  },
});
