/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// GROWTH-LOOP local DB fixtures: a user with a brand, one connected account per platform, works, publish jobs, posts and numbers. All synthetic.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { positionAndWorkSql } from '../schedule-drafts/replay.mjs';
import { replay } from '../platform-position/replay.mjs';
import { OPENED } from '../open-grants/list.mjs';
import { read } from '../runtime-view-perf/local-db.mjs';

export const growthMigration = () => `packages/db/migrations/${readdirSync(resolve(import.meta.dirname, '../../migrations'))
  .filter(file => /^\d{4}_growth_loop\.sql$/.test(file)).sort().at(-1)}`;
// Replaying the foundation alone would silently restore the original goal admission check.
export const growthSql = () => read(growthMigration()) + '\n' + read('packages/db/migrations/0587_growth_goals_current_positioning.sql')
  + '\n' + read('packages/db/migrations/0588_work_copy_versions.sql')
  + '\n' + read('packages/db/migrations/0590_first_loop_writes.sql')
  // 0579 revokes every growth_* grant. Always finish with the current binding gates and grants.
  + '\n' + positionAndWorkSql()
  + '\n' + read('packages/db/migrations/' + readdirSync(resolve(import.meta.dirname, '../../migrations'))
    .find(file => /^\d{4}_growth_review_results\.sql$/.test(file))) + '\n' + replay(['growth_review_advice']);
export const PLATFORMS = ['instagram', 'tiktok', 'youtube', 'x'];
export const ENTRY = ['growth_review_results(uuid,uuid,uuid[],boolean)', 'growth_decide_review(uuid,jsonb,jsonb)',
  'growth_review_results(uuid,uuid,uuid[])', 'growth_position_preview(uuid,jsonb)', 'growth_position_confirm(uuid,jsonb)',
  'growth_position_receipt(uuid,uuid,uuid)', 'growth_summary(uuid,uuid,date,boolean)', 'growth_simulate_script(uuid,jsonb)',
  'growth_simulation_receipt(uuid,uuid,uuid)', 'growth_start_work(uuid,jsonb)', 'growth_simulate_publication(uuid,jsonb)',
  'growth_work_copy(uuid,uuid,uuid,bigint)', 'growth_save_copy(uuid,jsonb)',
  'growth_accept_goals(uuid,jsonb)', 'growth_save_slots(uuid,jsonb)', 'growth_take_slot(uuid,jsonb)', 'growth_record_publication(uuid,jsonb)',
  'growth_attach_post(uuid,jsonb)', 'growth_decide_review(uuid,jsonb)', 'growth_settle_try(uuid,jsonb)', 'growth_save_lesson(uuid,jsonb)',
  'growth_summary(uuid,uuid,date)', 'growth_publications_page(uuid,uuid,uuid,integer)',
  ...OPENED.filter(signature => signature.startsWith('growth_'))];

const accountSql = `CREATE SCHEMA IF NOT EXISTS growth_test;
CREATE OR REPLACE FUNCTION growth_test.account(a uuid,src uuid,plat text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE s opc_accounts;ap artifact_projects;n uuid:=gen_random_uuid();
BEGIN
 SELECT * INTO s FROM opc_accounts WHERE project_id=src;SELECT * INTO ap FROM artifact_projects p WHERE p.id=src;
 INSERT INTO artifact_projects(id,actor_id,module_id,skill_id,account,work_title,current_version) VALUES(n,a,ap.module_id,ap.skill_id,'account-'||n,'account title',0);
 INSERT INTO opc_accounts(project_id,actor_id,platform,account_key,source_version_id,business_id) VALUES(n,a,plat,'g-'||n,s.source_version_id,s.business_id);
 RETURN n;
END $$;
CREATE OR REPLACE FUNCTION growth_test.work(a uuid,src uuid,acct uuid,t text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE i opc_items;ap artifact_projects;n uuid:=gen_random_uuid();
BEGIN
 SELECT * INTO i FROM opc_items WHERE work_item_id=src;SELECT * INTO ap FROM artifact_projects p WHERE p.id=src;
 INSERT INTO artifact_projects(id,actor_id,module_id,skill_id,account,work_title,current_version) VALUES(n,a,ap.module_id,ap.skill_id,'work-'||n,t,0);
 INSERT INTO opc_items(work_item_id,plan_id,item_key,account_project_id,source_version_id,brief,day)
 VALUES(n,i.plan_id,gen_random_uuid(),acct,i.source_version_id,'brief',current_date);
 RETURN n;
END $$;`;

let seq = 0;
export async function tools(db) {
  const c = db.client;
  await c.query(read('packages/db/tests/content-erasure/fixture.sql'));
  await c.query(accountSql);
  const v = async (sql, args = [], client = c) => (await client.query(sql, args)).rows[0]?.v;
  const svc = async (sql, args = [], client = c) => {
    await client.query('SET ROLE service_role');
    try { return (await client.query(sql, args)).rows[0]?.v; } finally { await client.query('RESET ROLE'); }
  };
  const refused = async (promise, expected) => {
    const error = await promise.then(() => null, e => e);
    assert.ok(error, `expected ${expected}, but it was accepted`);
    assert.ok(error.message.includes(expected), `expected ${expected}, got ${error.message}`);
  };
  // One write command of the contract; `requestId` is new unless the caller repeats one.
  const run = (name, m, input, client = c) => svc(`SELECT growth_${name}($1,$2) v`,
    [m.a, JSON.stringify({ requestId: randomUUID(), businessId: m.business, ...input })], client);
  const summary = (m, from = null) => svc('SELECT growth_summary($1,$2,$3) v', [m.a, m.business, from]);
  const member = async () => {
    const a = randomUUID();
    await c.query('INSERT INTO profiles(id,credits) VALUES($1,100)', [a]);
    const f = await v('SELECT d7_test.artifacts($1) v', [a]);
    const first = await v('SELECT account_project_id v FROM opc_items WHERE work_item_id=$1', [f.workItem]);
    const business = await v('SELECT business_id v FROM opc_accounts WHERE project_id=$1', [first]);
    const m = { a, business, version: f.version, seedWork: f.workItem, seedAccount: first, seedContent: f.content, accounts: {}, connections: {} };
    for (const platform of PLATFORMS) {
      m.accounts[platform] = await v('SELECT growth_test.account($1,$2,$3) v', [a, first, platform]);
      m.connections[platform] = await connect(m, platform);
    }
    return m;
  };
  const connect = (m, platform) => v(`INSERT INTO social_connections(actor_id,business_id,account_project_id,role,source,platform,provider_account_id,status,
    consent_read,consent_publish,provider_can_publish) VALUES($1,$2,$3,'own','postforme',$4,$5,'connected',true,true,true) RETURNING id v`,
  [m.a, m.business, m.accounts[platform], platform, `pfm_growth_${++seq}`]);
  const work = (m, title = 'untitled work', platform = 'instagram') =>
    v('SELECT growth_test.work($1,$2,$3,$4) v', [m.a, m.seedWork, m.accounts[platform], title]);
  const job = (m, workItem, platforms, { state = 'claimed', provider = null } = {}) => v(`INSERT INTO social_publish_jobs(actor_id,business_id,
    idempotency_key,request_fingerprint,work_item_id,targets,state,provider_post_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id v`,
  [m.a, m.business, `growth-${randomUUID()}`, 'a'.repeat(64), workItem,
    JSON.stringify(platforms.map(p => ({ connectionId: m.connections[p], platform: p, providerAccountId: `acc_${p}` }))), state, provider]);
  // What the provider's receipts do to a job, in any order and as often as wanted.
  const receipt = (id, { state, provider = null, results = {} }) => c.query(`UPDATE social_publish_jobs SET state=$2,
    provider_post_id=coalesce(provider_post_id,$3),results=results||$4::jsonb,dispatched_at=coalesce(dispatched_at,now()) WHERE id=$1`,
  [id, state, provider, JSON.stringify(results)]);
  // A refresh of platform data: the post row the way publish_monitor_refresh_page writes it, plus today's number.
  const post = async (m, platform, { key = `post_${++seq}`, url = null, publishId = null, at = new Date(), metrics = {}, connection = m.connections[platform], source = 'postforme' } = {}) => {
    const id = await v(`INSERT INTO social_posts AS p(actor_id,connection_id,source,platform_post_id,post_url,posted_at,provider_publish_id) VALUES($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT(connection_id,source,platform_post_id) DO UPDATE SET post_url=COALESCE(EXCLUDED.post_url,p.post_url),
      provider_publish_id=COALESCE(EXCLUDED.provider_publish_id,p.provider_publish_id),updated_at=clock_timestamp() RETURNING id v`,
    [m.a, connection, source, key, url, at, publishId]);
    await c.query(`INSERT INTO social_metric_snapshots(actor_id,connection_id,post_id,captured_on,source,metrics) VALUES($1,$2,$3,current_date,$4,$5)
      ON CONFLICT(post_id,captured_on) WHERE post_id IS NOT NULL DO UPDATE SET metrics=EXCLUDED.metrics`, [m.a, connection, id, source, JSON.stringify(metrics)]);
    return id;
  };
  const today = () => v("SELECT to_char((now() AT TIME ZONE 'UTC')::date,'YYYY-MM-DD') v");
  const goals = async (m, rows, stage = {}) => run('accept_goals', m, { stage: { number: 1, startsOn: await today(), timeZone: 'UTC', expectedRevision: 0, ...stage },
    goals: rows.map(([platform, weeks, expectedVersion = 0, extra = {}]) => ({ platform, weeks, expectedVersion, source: 'user', positioningVersionId: m.version, ...extra })) });
  const manual = async (m, workItemId, platform, extra = {}) => (await run('record_publication', m, { source: 'manual', workItemId,
    connectionId: m.connections[platform], publishedAt: new Date(Date.now() - 60_000).toISOString(), url: null, contentVersionId: null, ...extra })).publications[0];
  const erase = async (m, workItem) => {
    const preview = await v('SELECT content_erasure_preview($1,$2,$3) v', [m.a, 'artifact', workItem]);
    return v('SELECT content_erasure_confirm($1,$2,$3,$4) v', [m.a, 'artifact', workItem, preview.previewHash ?? preview.hash]);
  };
  const row = async (table, id) => (await c.query(`SELECT * FROM ${table} WHERE id=$1`, [id])).rows[0];
  return { c, v, svc, refused, run, summary, member, connect, work, job, receipt, post, today, goals, manual, erase, row };
}
