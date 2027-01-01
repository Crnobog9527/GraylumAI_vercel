/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { setup } from '../work-versions/recovery-fixture.mjs';
import { read } from '../runtime-view-perf/local-db.mjs';

export async function activeGoal(client, fourPlatforms = false) {
  if (!(await client.query("select to_regprocedure('b2a_test.fixture()') id")).rows[0].id) {
    await client.query(read('packages/db/tests/erasure-b2a/fixture.sql'));
  }
  await client.query(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'", `gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  const f = await setup(client, { title: 'ONLY_A', xacct: fourPlatforms, modes: [], withTry: false, slotPlatforms: ['tiktok'] });
  const { a: actor, businessId: business, tt, slotId } = f;
  const bindingId = f.inv.accounts.find(row => row.platform === 'tiktok').bindingId;
  const { workItemId: item } = await f.write('start_work', { slotId, expectedRevision: 1, title: 'OLD_TITLE', platform: 'tiktok', bindingId });
  await f.addSlot({ platforms: ['instagram'], title: 'ONLY_IG' });
  const { id: connection } = await f.one(`insert into social_connections(actor_id,business_id,account_project_id,platform,role,status,
    consent_read,source,last_success_at) values($1,$2,$3,'tiktok','own','connected',true,'manual',now()) returning id`, actor, business, tt);
  const { id: post } = await f.one(`insert into social_posts(actor_id,connection_id,source,platform_post_id,posted_at,title_excerpt)
    values($1,$2,'manual',gen_random_uuid()::text,now(),'PRIVATE_POST') returning id`, actor, connection);
  await client.query(`insert into social_metric_snapshots(actor_id,connection_id,post_id,captured_on,source,metrics)
    values($1,$2,$3,current_date,'manual','{"views":7}')`, [actor, connection, post]);
  const { id } = await f.one("select goal_coach_session($1,gen_random_uuid(),$2,'all',true) id", actor, business);
  return { actor, business, item, id };
}
