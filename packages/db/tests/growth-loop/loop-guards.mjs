/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';

export async function verifyLoopGuards({ c, svc, m, pub, versions, reopen, secondTab, workItemId, post, platform }) {
  // A receipt is a read, even while another tab holds the manuscript for an edit.
  await secondTab.query('BEGIN');
  try {
    const held = await secondTab.query('SELECT work_item_id FROM opc_items WHERE work_item_id=$1 FOR UPDATE', [workItemId]);
    assert.equal(held.rowCount, 1);
    await c.query("SET lock_timeout = '750ms'");
    assert.deepEqual(await reopen(m, m.business), versions);
  } finally {
    await secondTab.query('ROLLBACK');
    await c.query('RESET lock_timeout');
  }

  // Simulate a legacy manual association. The same post counts before association, but not afterwards.
  const engagement = async () => (await svc('SELECT growth_summary($1,$2,NULL,true) v', [m.a, m.business]))
    .engagement.find(row => row.platform === platform);
  await c.query('BEGIN');
  try {
    const metrics = { views: 300, likes: 17, comments: 3, shares: 2 };
    const id = await post(m, platform, { metrics });
    const before = await engagement();
    assert.deepEqual([before.likes, before.comments, before.shares], [17, 3, 2]);
    await c.query('UPDATE growth_publications SET post_id=$2 WHERE id=$1 AND simulated', [pub.id, id]);
    const after = await engagement();
    assert.deepEqual([after.likes, after.comments, after.shares], [null, null, null]);
  } finally {
    await c.query('ROLLBACK');
  }
}
