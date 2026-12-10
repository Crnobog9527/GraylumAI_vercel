/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function checkOwnLedgerRead(db, owner, other, bulk) {
  const admin = randomUUID();
  const subjects = [owner, other, bulk];
  const visible = async actor => {
    await db.query("select set_config('request.jwt.claim.sub', $1, true)", [actor]);
    const { rows } = await db.query(
      'select user_id, count(*)::int as n from credit_transactions where user_id = any($1::uuid[]) group by user_id',
      [subjects],
    );
    return Object.fromEntries(rows.map(row => [row.user_id, row.n]));
  };
  await db.query('begin');
  try {
    await db.query("insert into profiles(id, credits, role, status) values ($1, 0, 'admin', 'active')", [admin]);
    await db.query('set local role authenticated');
    assert.deepEqual(await visible(owner), { [owner]: 7 });
    assert.deepEqual(await visible(other), { [other]: 1 });
    assert.deepEqual(await visible(''), {});
    assert.deepEqual(await visible(admin), { [owner]: 7, [other]: 1, [bulk]: 1500 });

    await db.query('reset role');
    await db.query('insert into account_erasure_requests(profile_id, request_id) values ($1, $2), ($3, $4)',
      [owner, randomUUID(), admin, randomUUID()]);
    await db.query('set local role authenticated');
    assert.deepEqual(await visible(owner), {});
    assert.deepEqual(await visible(admin), {});
    await db.query('set local role anon');
    await assert.rejects(db.query('select id from credit_transactions limit 1'), { code: '42501' });
  } finally {
    await db.query('rollback');
  }
}
