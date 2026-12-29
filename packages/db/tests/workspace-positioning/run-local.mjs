// Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { localDb, read } from '../runtime-view-perf/local-db.mjs';

const db = await localDb();
const peer = new Client({connectionString: `postgres://postgres@${db.address}/perf`});
try {
  await peer.connect();
  db.sql(read('packages/db/tests/workspace-positioning/fixture.sql'));
  db.sql(read('packages/db/tests/workspace-positioning/confirm.sql'));
  const actor = (await db.client.query('SELECT ws_test.actor() AS id')).rows[0].id;
  const seed = async () => (await db.client.query('SELECT ws_test.confirm_input($1) AS input', [actor])).rows[0].input;
  const confirm = async (client, input) => (await client.query('SELECT opc_confirm_step($1,$2) AS draft', [actor, input])).rows[0].draft;
  for (const retry of [true, false]) {
    const input = await seed();
    const other = structuredClone(input);
    if (!retry) {
      other.requestId = randomUUID();
      other.values.i1.value = '另一窗口';
    }
    const race = await Promise.allSettled([confirm(db.client, input), confirm(peer, other)]);
    const failures = race.filter(item => item.status === 'rejected');
    assert.deepEqual(failures.map(item => item.reason.message), retry ? [] : ['OPC_INFORMATION_CONFLICT']);
    const rows = await db.client.query('SELECT id FROM artifact_confirmations WHERE round_id=$1', [input.roundId]);
    assert.equal(rows.rowCount, 1);
    for (const item of race) if (item.status === 'fulfilled') {
      assert.equal(item.value.snapshot.steps.s1.confirmationId, rows.rows[0].id);
    }
  }
  console.log('Workspace step confirmation: permissions, rollback, stale reads, retries and two concurrent clients passed.');
} finally {
  await peer.end();
  await db.close();
}
