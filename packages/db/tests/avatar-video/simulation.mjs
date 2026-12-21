/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { read } from '../runtime-view-perf/local-db.mjs';

export async function checkSimulation(db, actor, other, args, report) {
  const c = db.client;
  const migration = read('packages/db/migrations/0574_avatar_video_simulation.sql');
  const sql = 'SELECT avatar_video_simulation($1,$2,$3,$4) v';
  const request = args[1];
  const run = async (action, seconds = null, client = c, owner = actor, id = request) =>
    (await client.query(sql, [owner, id, action, seconds])).rows[0].v;
  for (const role of ['anon','authenticated']) {
    await c.query('SET ROLE ' + role);
    await assert.rejects(run('claim'), e => e.code === '42501');
    await c.query('RESET ROLE');
  }
  await assert.rejects(run('claim', null, c, other), /AVATAR_SIMULATION_MISSING/);
  await assert.rejects(run('completed', 0), /AVATAR_SIMULATION_INVALID/);
  assert.equal((await run('completed', 3)).state, 'idle');
  const second = new c.constructor({ connectionString: 'postgres://postgres@' + db.address + '/' + c.database });
  await second.connect();
  try {
    await second.query('SET ROLE service_role');
    await c.query('SET ROLE service_role');
    const pair = await Promise.all([run('claim'), run('claim', null, second)]);
    assert.deepEqual(pair.map(x => x.claimed).sort(), [false,true]);
    assert.equal((await run('recover')).state, 'running');
    assert.equal((await run('claim')).claimed, false);
    assert.equal((await run('completed', 5)).seconds, 5);
    assert.equal((await run('failed')).state, 'completed');
    assert.equal((await run('completed', 9)).seconds, 5);
  } finally {
    await second.end();
    await c.query('RESET ROLE');
  }
  await c.query(migration);
  assert.equal((await run('read')).seconds, 5);
  for (const action of ['recover', 'failed', 'completed']) {
    const id = randomUUID();
    await c.query("SELECT avatar_video_prepare($1,$2,$3,$4,'photo',$5,'9:16')", [actor,id,...args.slice(2)]);
    const act = name => run(name, name === 'completed' ? 4 : null, c, actor, id);
    await c.query("UPDATE profiles SET membership_level='free' WHERE id=$1", [actor]);
    await assert.rejects(act('claim'), /AVATAR_DENIED/);
    await c.query("UPDATE profiles SET membership_level='gold' WHERE id=$1", [actor]);
    assert.equal((await act('claim')).claimed, true);
    await c.query("UPDATE profiles SET membership_level='free' WHERE id=$1", [actor]);
    await c.query("UPDATE avatar_video_preparations SET simulation_started_at=now()-interval '24 hours' WHERE request_id=$1", [id]);
    assert.equal((await act(action)).state, action === 'recover' ? 'manual' : action);
    assert.equal((await act('claim')).claimed, false);
    await c.query("UPDATE profiles SET membership_level='gold' WHERE id=$1", [actor]);
  }
  report.checks.push('simulation only: service role, isolated owner, exclusive claim, replay, terminal result, timeout without retry');
}
