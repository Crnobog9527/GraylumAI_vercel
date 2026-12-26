/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// REVIEW-COACH RC-1 (migration 0457): local PostgreSQL built from repository files only. No provider, model or staging.
// Run: node packages/db/tests/publish-monitor-coach/migration-local.mjs --local-only
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { localDb, read, root } from '../runtime-view-perf/local-db.mjs';
import { resolve } from 'node:path';
import { fixtureSql, laterRedefinitions, replaySql } from '../publish-monitor/fixtures.mjs';
import { generateDataset } from '../../../api/src/services/publishMonitor/coach/simulatedDataset.ts';
import { seedSql } from './seed-sql.mjs';

const MIGRATION = 'packages/db/migrations/0457_publish_monitor_review_coach_foundation.sql';
const SAMPLES = JSON.parse(read('packages/db/tests/publish-monitor-coach/claim-samples.json'));
// Claims as the app's scheduler test builds them (reviews.test.ts reads the same file): same keys, same kind of value per key.
const kind = value => (value === null ? 'null' : typeof value === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value) ? 'uuid' : typeof value);
const NULLABLE = ['modelId', 'businessId'];
const sameShape = (actual, sample) => {
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(sample).sort());
  for (const key of Object.keys(sample)) {
    const [a, b] = [kind(actual[key]), kind(sample[key])];
    assert.ok(a === b || (NULLABLE.includes(key) && (a === 'null' || b === 'null')), `${key}: ${a} vs ${b}`);
  }
};
const db = await localDb(), c = db.client, report = { build: db.build, checks: [] };
const v = async (sql, args = []) => (await c.query(sql, args)).rows[0]?.v;
const svc = async (sql, args = []) => {
  await c.query('SET ROLE service_role');
  try { return (await c.query(sql, args)).rows[0]?.v; } finally { await c.query('RESET ROLE'); }
};
const claim = () => svc('SELECT publish_monitor_review_claim(20) v');
const step = (r, action, reason = null) => svc('SELECT publish_monitor_review_step($1,$2,$3,$4) v', [r.id, r.token, action, reason]);
const run = id => c.query('SELECT * FROM social_review_runs WHERE id=$1', [id]).then(x => x.rows[0]);
const finish = (id, ago) => c.query(`UPDATE social_review_runs SET status='completed',lease_expires_at=NULL,
 finished_at=now()-$2::interval WHERE id=$1`, [id, ago]);
const coach = on => c.query(`INSERT INTO system_settings(key,value) VALUES('publish_monitor_coach_enabled',$1)
 ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`, [JSON.stringify(on)]);
// A brand whose confirmed positioning report carries content pillars (same chain as pm_test.member).
const brandSql = `CREATE OR REPLACE FUNCTION pm_test.brand(a uuid,plat text,report jsonb) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE ac uuid:=pm_test.member(a,plat);v uuid:=gen_random_uuid();r uuid:=gen_random_uuid();src artifact_projects;
BEGIN
 SELECT p.* INTO src FROM opc_accounts o JOIN artifact_versions x ON x.id=o.source_version_id
  JOIN artifact_projects p ON p.id=x.project_id WHERE o.project_id=ac;
 INSERT INTO artifact_rounds(id,project_id,revision_id,package_hash,workflow,workflow_hash,template_hash,state,steps)
 SELECT r,src.id,revision_id,package_hash,workflow,workflow_hash,template_hash,'published','{}' FROM artifact_rounds
  WHERE project_id=src.id LIMIT 1;
 INSERT INTO artifact_versions(id,project_id,round_id,version,report,report_hash,evidence_ids)
 VALUES(v,src.id,r,2,report,repeat('f',64),'[]');
 UPDATE opc_businesses SET current_source_version_id=v WHERE id=(SELECT business_id FROM opc_accounts WHERE project_id=ac);
 RETURN (SELECT business_id FROM opc_accounts WHERE project_id=ac);
END $$;`;
const connect = (a, business, platform) => c.query(`INSERT INTO social_connections(actor_id,business_id,account_project_id,role,source,
 platform,status,consent_read) SELECT a,business_id,project_id,'own','manual',platform,'connected',true
 FROM (SELECT $1::uuid a,business_id,project_id,platform FROM opc_accounts WHERE actor_id=$1 AND business_id=$2 AND platform=$3) x`,
[a, business, platform]);

try {
  await c.query(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await c.query(read('packages/db/tests/workspace-positioning/fixture.sql'));
  await c.query(fixtureSql);
  await c.query(brandSql);
  await c.query(`INSERT INTO membership_plans(name,level,allow_fusion_review,allow_fusion_compare,library_storage_bytes,
   own_data_window_days,allow_weekly_auto_review,allow_benchmark_monitor) VALUES('RC1 Gold','gold',true,true,0,90,true,true)`);
  await c.query(`INSERT INTO system_settings(key,value) VALUES('publish_monitor_enabled','true'),
   ('publish_monitor_review_enabled','true') ON CONFLICT(key) DO UPDATE SET value='true'`);
  await c.query(`INSERT INTO system_settings(key,value) VALUES('publish_monitor_review_max_usd','"1"')
   ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`);
  const gold = await v('SELECT ws_test.actor() v');
  await c.query("UPDATE profiles SET membership_level='gold',credits=100 WHERE id=$1", [gold]);
  const report1 = { generatedReport: { data: { data: { content: { pillars: ['干货教程', '日常记录', ' '] } }, textEdited: [] } } };
  const brandA = await v("SELECT pm_test.brand($1,'xiaohongshu',$2) v", [gold, report1]);
  const brandB = await v("SELECT pm_test.brand($1,'youtube','{}') v", [gold]);
  await connect(gold, brandA, 'xiaohongshu');
  await connect(gold, brandB, 'youtube');
  await svc('SELECT publish_monitor_set_auto_review($1,true) v', [gold]);
  await c.query("UPDATE social_monitor_settings SET auto_review_enabled_at=now()-interval '8 days' WHERE actor_id=$1", [gold]);

  // Coach setting absent: the old claim exactly, one per user, the old output shape the deployed app parses strictly.
  const [legacy] = await claim();
  sameShape(legacy, SAMPLES.legacy);
  assert.deepEqual(await claim(), []);
  const legacyRow = await run(legacy.id);
  assert.equal(legacyRow.business_id, null); assert.equal(legacyRow.cadence, 'weekly'); assert.equal(legacyRow.attempt, 1);
  report.checks.push('coach setting off: claim output and behaviour are the old per-user weekly review');

  // Interrupted with no execution (or a closed bill): retried with a new request in the same session, three attempts.
  let current = legacy;
  for (const attempt of [2, 3]) {
    const out = await step(current, 'skip', 'RUNTIME_INTERRUPTED');
    assert.equal(out.state, 'retrying');
    const row = await run(legacy.id);
    assert.equal(row.status, 'claimed'); assert.equal(row.attempt, attempt);
    assert.notEqual(row.runtime_request_id, current.requestId); assert.equal(row.runtime_session_id, legacy.sessionId);
    assert.equal(Number(row.max_cost_usd), 1); assert.deepEqual(row.prior_bill2_run_ids, []);
    const [again] = await claim();
    assert.equal(again.id, legacy.id); assert.equal(again.requestId, row.runtime_request_id);
    assert.equal((await step(again, 'observe')).expired, false);
    current = again;
  }
  await step(current, 'skip', 'RUNTIME_INTERRUPTED');
  const ended = await run(legacy.id);
  assert.equal(ended.status, 'skipped'); assert.equal(ended.skip_reason, 'RUNTIME_INTERRUPTED'); assert.equal(ended.attempt, 3);
  report.checks.push('RUNTIME_INTERRUPTED retries the same period twice with new request ids, then records the skip');

  await c.query('DELETE FROM social_review_runs WHERE actor_id=$1', [gold]);
  const [balance] = await claim();
  await step(balance, 'skip', 'BALANCE_LOW');
  assert.equal((await run(balance.id)).status, 'skipped');
  report.checks.push('other skip reasons still end the period at once');

  // Coach on: one review per brand, one at a time per user; old per-user rows count for every brand.
  await c.query('DELETE FROM social_review_runs WHERE actor_id=$1', [gold]);
  await coach(true);
  await c.query(`INSERT INTO social_review_runs(actor_id,period_start,status,runtime_request_id,finished_at,created_at)
   VALUES($1,current_date-2,'completed',gen_random_uuid(),now()-interval '2 days',now()-interval '2 days')`, [gold]);
  assert.deepEqual(await claim(), []);
  report.checks.push('turning the coach on adds no early review after a recent old-style review');
  await c.query('DELETE FROM social_review_runs WHERE actor_id=$1', [gold]);
  const [first] = await claim();
  sameShape(first, SAMPLES.brand);
  assert.equal(first.cadence, 'weekly'); assert.equal(first.attempt, 1);
  assert.deepEqual(await claim(), []);
  await finish(first.id, '1 minute');
  const [second] = await claim();
  assert.deepEqual(new Set([first.businessId, second.businessId]), new Set([brandA, brandB]));
  await finish(second.id, '1 minute');
  assert.deepEqual(await claim(), []);
  report.checks.push('coach on: each brand gets its own review, never two in flight for one user');

  const profileA = await v('SELECT to_jsonb(p) v FROM social_coach_profiles p WHERE business_id=$1', [brandA]);
  assert.deepEqual(profileA.pillars.map(p => [p.key, p.name]), [['p1', '干货教程'], ['p2', '日常记录']]);
  assert.equal(profileA.pillars_source, 'extracted');
  const profileB = await v('SELECT to_jsonb(p) v FROM social_coach_profiles p WHERE business_id=$1', [brandB]);
  assert.deepEqual(profileB.pillars, []); assert.equal(profileB.pillars_source, null);
  report.checks.push('first sight of a brand extracts pillars from its confirmed report; none stays empty, not invented');

  // Cadence: monthly after 28 days, quarterly after 91 days or when an account stage changes.
  await c.query('DELETE FROM social_review_runs WHERE actor_id=$1', [gold]);
  await c.query("UPDATE social_monitor_settings SET auto_review_enabled_at=now()-interval '40 days' WHERE actor_id=$1", [gold]);
  const monthly = await claim();
  assert.equal(monthly[0].cadence, 'monthly');
  await finish(monthly[0].id, '1 minute');
  const [next] = await claim();
  assert.notEqual(next.businessId, monthly[0].businessId); assert.equal(next.cadence, 'monthly');
  await finish(next.id, '1 minute');
  assert.deepEqual(await claim(), []);
  await c.query("UPDATE social_review_runs SET finished_at=now()-interval '8 days' WHERE actor_id=$1", [gold]);
  const [weekly] = await claim();
  assert.equal(weekly.cadence, 'weekly');
  await finish(weekly.id, '8 days');
  await c.query("UPDATE opc_accounts SET stage='growing' WHERE business_id=$1", [weekly.businessId]);
  const [quarterly] = await claim();
  assert.equal(quarterly.cadence, 'quarterly'); assert.equal(quarterly.businessId, weekly.businessId);
  const stagesOf = () => v('SELECT strategy_check_stages v FROM social_coach_profiles WHERE business_id=$1', [weekly.businessId]);
  // A skipped strategy check does not consume the stage change: it is scheduled again.
  await step(quarterly, 'skip', 'BALANCE_LOW');
  assert.ok(!Object.values(await stagesOf()).includes('growing'));
  // A week later (the skip itself starts the next period, so its period key differs from the skipped one).
  await c.query(`UPDATE social_review_runs SET finished_at=finished_at-interval '7 days 1 minute' WHERE actor_id=$1`, [gold]);
  const [again] = await claim();
  assert.equal(again.cadence, 'quarterly'); assert.equal(again.businessId, weekly.businessId);
  // Completed: the stages seen are recorded and the next due review is no longer a strategy check.
  const reviewPolicy = { q: 100, uTurnUsd: 0.04, gCredits: 24, minCredits: 6, uModelCredits: 24, historyItems: 0, inputBytes: 1000,
    limits: { model: 1, paidTools: 0, freeTools: 0, decisions: 0 }, stopLoss: { limitUsd: 1000, p: 8, poolSize: 8, uFastUsd: 1, uBigUsd: 5 },
    review: { mode: 'weekly' } };
  const reviewTurn = await svc('SELECT turn_open($1,$2,$3,$4,$5) v', [gold, again.sessionId, again.requestId, 'review', JSON.stringify(reviewPolicy)]);
  await svc("SELECT turn_close($1,$2,'completed','[]'::jsonb,true,false,NULL) v", [gold, reviewTurn.turnId]);
  assert.equal((await step(again, 'observe')).state, 'completed');
  assert.equal((await run(again.id)).status, 'completed');
  assert.ok(Object.values(await stagesOf()).includes('growing'));
  await c.query("UPDATE social_review_runs SET finished_at=now()-interval '8 days' WHERE actor_id=$1", [gold]);
  assert.notEqual((await claim()).find(x => x.businessId === weekly.businessId)?.cadence, 'quarterly');
  await c.query('DELETE FROM social_review_runs WHERE actor_id=$1', [gold]);
  await c.query("UPDATE social_monitor_settings SET auto_review_enabled_at=now()-interval '100 days' WHERE actor_id=$1", [gold]);
  assert.equal((await claim())[0].cadence, 'quarterly');
  report.checks.push('cadence: monthly after 28 days, quarterly after 91 days or a stage change that only a completed check consumes');
  await coach(false);
  await c.query('DELETE FROM social_review_runs WHERE actor_id=$1', [gold]);

  // Facts: settle the simulated dataset and compare with its ground truth.
  const today = await v("SELECT (now() AT TIME ZONE 'UTC')::date::text v");
  const dataset = generateDataset({ asOf: today });
  const sim = await v('SELECT ws_test.actor() v');
  await c.query("UPDATE profiles SET membership_level='gold' WHERE id=$1", [sim]);
  const businesses = {};
  for (const account of dataset.accounts) {
    const project = await v('SELECT pm_test.member($1,$2) v', [sim, account.connections[0].platform]);
    businesses[account.key] = await v('SELECT business_id v FROM opc_accounts WHERE project_id=$1', [project]);
  }
  await c.query(seedSql(dataset, sim, businesses));
  let settled = 0, batch;
  while ((batch = await svc('SELECT publish_monitor_settle_facts(5000) v')) > 0) settled += batch;
  assert.equal(await svc('SELECT publish_monitor_settle_facts(5000) v'), 0);
  const facts = new Map((await c.query(`SELECT sp.platform_post_id k,to_jsonb(f) f FROM social_post_facts f
   JOIN social_posts sp ON sp.id=f.post_id WHERE f.actor_id=$1`, [sim])).rows.map(r => [r.k, r.f]));
  const posts = dataset.accounts.flatMap(a => a.posts.map(p => ({ post: p, truth: a.settled.find(s => s.postKey === p.key) })))
    .filter(x => x.post.visibility !== 'not_imported' && Date.parse(x.post.postedAt) <= Date.now() - 7 * 86_400_000);
  assert.equal(facts.size, posts.length); assert.equal(settled, posts.length);
  let day7 = 0, imported = 0;
  for (const { post, truth } of posts) {
    const fact = facts.get(post.platformPostId);
    // A missing exact day falls back to day 8-9 and says so in day7_on; only the exact day must equal the truth.
    const on = (days) => new Date(Date.parse(post.postedAt.slice(0, 10)) + days * 86_400_000).toISOString().slice(0, 10);
    if (fact.day7) {
      day7++;
      const metric = post.platform === 'x' ? 'impressions' : 'views';
      if (fact.day7_on === on(7)) assert.deepEqual(fact.day7, truth.day7);
      else assert.ok([on(8), on(9)].includes(fact.day7_on) && fact.day7[metric] >= truth.day7[metric]);
    }
    if (fact.import_cumulative && post.visibility === 'cumulative_at_import') {
      imported++; assert.deepEqual(fact.import_cumulative, truth.cumulativeAtImport.metrics);
    }
    if (fact.day30 && fact.day30_on === on(30)) assert.deepEqual(fact.day30, truth.day30);
    assert.equal(fact.business_id, businesses[post.account]);
  }
  assert.ok(day7 > 250 && imported > 20, `${day7} ${imported}`);
  const outage = dataset.accounts.find(a => a.key === 'B').outages[0];
  const lost = posts.filter(x => x.post.platform === 'youtube' && x.post.account === 'B' && x.post.visibility === 'daily')
    .map(x => facts.get(x.post.platformPostId)).filter(f => f.day7 === null);
  assert.ok(lost.length > 0 && lost.every(f => f.missing_fields.includes('day7')), JSON.stringify(outage));
  report.checks.push(`settled ${settled} posts: day-7/30 and import values equal the dataset's ground truth; outage marks day7 missing`);

  // Block A trend rows: owner scoped, plan window only, day-7 numbers from the facts, followers only where the platform has them.
  const trend = await svc('SELECT publish_monitor_trend_series($1,90) v', [sim]);
  assert.equal(trend.connections.length, dataset.accounts.flatMap(a => a.connections).length);
  const since = Date.now() - 90 * 86_400_000;
  for (const conn of trend.connections) {
    const key = Object.keys(businesses).find(k => businesses[k] === conn.businessId);
    const truth = dataset.accounts.flatMap(a => a.posts).filter(p => p.account === key && p.platform === conn.platform
      && p.visibility !== 'not_imported'
      && Date.parse(p.postedAt) >= since);
    assert.ok(Math.abs(conn.posts.length - truth.length) <= 2, `${conn.platform} ${conn.posts.length} vs ${truth.length}`);
    assert.ok(conn.posts.every(p => Date.parse(p.postedAt) >= since - 86_400_000));
    assert.ok(conn.posts.some(p => p.day7 && Number.isFinite(p.day7[conn.platform === 'x' ? 'impressions' : 'views'])), conn.platform);
    const spec = dataset.accounts.find(a => a.key === key).connections.find(x => x.platform === conn.platform);
    if (!spec.followersProvided) assert.deepEqual(conn.followers, []);
    else assert.ok(conn.followers.length > 0 && conn.followers.every(f => Number.isFinite(f.value)), conn.platform);
  }
  assert.deepEqual((await svc('SELECT publish_monitor_trend_series($1,30) v', [gold])).connections
    .filter(x => trend.connections.some(t => t.id === x.id)), []);
  await assert.rejects(svc('SELECT publish_monitor_trend_series($1,0) v', [sim]), /PUBLISH_MONITOR_INPUT_INVALID/);
  assert.deepEqual((await c.query(`SELECT has_function_privilege(r,'publish_monitor_trend_series(uuid,integer)','EXECUTE') ok
   FROM unnest(ARRAY['anon','authenticated','service_role']) r`)).rows.map(r => r.ok), [false, false, true]);
  report.checks.push('trend rows: own connections only, 90-day posts with day-7 numbers, followers only where provided, service-role only');

  // Review pack rows: one round trip, owner and brand scoped, long-run facts not cut to the 90-day window.
  const runId = await v(`INSERT INTO social_review_runs(actor_id,business_id,period_start,status,runtime_request_id,finished_at)
   VALUES($1,$2,current_date,'completed',gen_random_uuid(),now()) RETURNING id v`, [sim, businesses.A]);
  await c.query(`INSERT INTO social_review_experiments(actor_id,business_id,proposed_in,kind,hypothesis,action,metric,target_mult,
   match,evidence,period_start,period_end) VALUES($1,$2,$3,'tactic','h','a','views',1.5,'{"pillar_key":"p1"}','{"post_ids":[]}',
   current_date,current_date+14)`, [sim, businesses.A, runId]);
  const anyPost = await v('SELECT post_id v FROM social_post_facts WHERE business_id=$1 ORDER BY posted_at DESC LIMIT 1', [businesses.A]);
  await c.query(`INSERT INTO social_post_diagnostics(actor_id,business_id,post_id,platform,source,rates,opening_text,captured_on,
   confirmed_at,review_run_id) VALUES($1,$2,$3,'xiaohongshu','manual','{"bounce_2s":0.6}','开头第一句',current_date,now(),$4)`,
  [sim, businesses.A, anyPost, runId]);
  const pack = await svc('SELECT publish_monitor_review_pack_rows($1,$2,30) v', [sim, businesses.A]);
  const sources = await v('SELECT jsonb_object_agg(id,source) v FROM social_posts WHERE actor_id=$1', [sim]);
  assert.ok(pack.facts.every(f => f.source === sources[f.postId] && f.source !== undefined));
  const chatSession = await v(`INSERT INTO runtime_sessions(id,actor_id,start_request_id,start_payload,scope)
    VALUES(gen_random_uuid(),$1,gen_random_uuid(),'{}','{"kind":"positioning_draft"}') RETURNING id v`, [sim]);
  const chat = await svc('SELECT coach_pack_turn_read($1,$2,$3) v', [sim, chatSession, businesses.A]);
  assert.ok(chat.rows.facts.length && chat.rows.facts.every(f => f.source === sources[f.postId] && f.source !== undefined));
  assert.equal((await svc('SELECT coach_pack_turn_read($1,$2,$3) v', [gold, chatSession, businesses.A])).kind, 'unavailable');
  report.checks.push('scheduled and chat reviews preserve post sources and reject another actor’s session');
  assert.ok(pack.facts.some(f => Date.parse(f.postedAt) < Date.now() - 100 * 86_400_000));
  assert.equal(pack.experiments.length, 1); assert.equal(pack.diagnostics[0].openingText, '开头第一句');
  assert.equal(pack.diagnostics[0].dropSecond, null);
  const recent = dataset.accounts.find(x => x.key === 'A').posts.filter(p => Date.parse(p.postedAt) > Date.now() - 7 * 86_400_000);
  assert.equal(pack.recent.length, recent.length);
  assert.ok(pack.recent.every(r => Date.parse(r.postedAt) > Date.now() - 14 * 86_400_000) && recent.length > 0);
  assert.equal(pack.facts.every(f => typeof f.title === 'string'), true);
  const xhs = pack.followers.find(f => f.platform === 'xiaohongshu');
  const truth = dataset.accounts.find(a => a.key === 'A').snapshots.filter(x => !x.postKey && x.platform === 'xiaohongshu');
  assert.equal(xhs.points.length, truth.length); assert.equal(xhs.points.at(-1).value, truth.at(-1).metrics.followers);
  assert.equal(pack.strategy, null);
  const strategyPack = await svc('SELECT publish_monitor_review_pack_rows($1,$2,30) v', [gold, brandA]);
  assert.deepEqual(strategyPack.strategy, { content: { pillars: ['干货教程', '日常记录', ' '] } });
  await assert.rejects(svc('SELECT publish_monitor_review_pack_rows($1,$2,30) v', [gold, businesses.A]), /BUSINESS_NOT_FOUND/);
  await assert.rejects(svc('SELECT publish_monitor_review_pack_rows($1,$2,0) v', [sim, businesses.A]), /INPUT_INVALID/);
  report.checks.push('pack rows return facts beyond 100 days, experiments and diagnostics for the owner brand only');

  // RC-3b (migration 0491): a delivered brand review writes its checked output into the ledger and the facts, once, under its lease.
  await c.query(`INSERT INTO social_coach_profiles(actor_id,business_id,pillars,pillars_source) VALUES($1,$2,$3,'user')
   ON CONFLICT(actor_id,business_id) DO UPDATE SET pillars=EXCLUDED.pillars`,
  [sim, businesses.A, JSON.stringify([{ key: 'p1', name: 'a', definition: 'a' }, { key: 'p2', name: 'b', definition: 'b' }])]);
  const experiment = (start, end, extended = false) => v(`INSERT INTO social_review_experiments(actor_id,business_id,proposed_in,kind,status,
   hypothesis,action,metric,target_mult,match,evidence,period_start,period_end,extended_once) VALUES($1,$2,$3,'tactic','running','h','a','views',1.5,
   '{"pillar_key":"p1","platform":"xiaohongshu"}','{"post_ids":[]}',current_date+$4::int,current_date+$5::int,$6) RETURNING id v`,
  [sim, businesses.A, runId, start, end, extended]);
  const [done, retry, outside, spent] = [await experiment(-40, -20), await experiment(-40, -20), await experiment(-40, -20), await experiment(-40, -20, true)];
  const result = (verdict, next) => ({ verdict, reason: null, lean: null, matched_posts: [], samples: 4, median: 10, vs_baseline: 1.6, next_status: next });
  const leaseToken = await v('SELECT gen_random_uuid() v');
  const coachRun = await v(`INSERT INTO social_review_runs(actor_id,business_id,period_start,status,runtime_request_id,lease_token,lease_expires_at,pack)
   VALUES($1,$2,current_date-400,'claimed',gen_random_uuid(),$3,now()+interval '1 hour',$4) RETURNING id v`,
  [sim, businesses.A, leaseToken, JSON.stringify({ review: { ledger: { to_review: [{ id: done, result: result('worked', 'concluded') },
    { id: retry, result: result('inconclusive', 'extended') }, { id: spent, result: result('inconclusive', 'extended') }] } } })]);
  const untagged = (await c.query('SELECT post_id FROM social_post_facts WHERE business_id=$1 AND pillar_key IS NULL LIMIT 2', [businesses.A])).rows.map(r => r.post_id);
  const otherBrand = await v('SELECT post_id v FROM social_post_facts WHERE business_id=$1 AND pillar_key IS NULL LIMIT 1', [businesses.B]);
  assert.equal(untagged.length, 2); assert.ok(otherBrand);
  const newExperiment = { kind: 'tactic', layer: null, hypothesis: 'h2', action: 'a2', metric: 'views', target_mult: 1.5, target_line: null,
    match: { pillar_key: 'p2', platform: 'xiaohongshu' }, baseline: { metric: 'views', median: 9, samples: 5, window_weeks: 8, basis: 'day7' },
    evidence: { post_ids: [], metrics: [] }, period_start: '2030-01-01', period_end: '2030-01-07' };
  const payload = { experiments: [newExperiment], verdict_notes: [{ experiment_id: done, note: '数据够，做法有效' }, { experiment_id: outside, note: 'x' }],
    tags: [{ post_id: untagged[0], pillar_key: 'p2' }, { post_id: untagged[1], pillar_key: 'p9' }, { post_id: otherBrand, pillar_key: 'p1' }] };
  const save = (body, token = leaseToken) => svc('SELECT publish_monitor_review_save_coach($1,$2,$3) v', [coachRun, token, JSON.stringify(body)]);
  const row = id => v('SELECT to_jsonb(e) v FROM social_review_experiments e WHERE id=$1', [id]);
  assert.deepEqual(await save(payload), { saved: true, concluded: 2, proposed: 1, tagged: 1 });
  const [d, r, o, sp] = [await row(done), await row(retry), await row(outside), await row(spent)];
  assert.deepEqual([d.status, d.verdict, d.verdict_in, d.verdict_detail.note], ['concluded', 'worked', coachRun, '数据够，做法有效']);
  assert.deepEqual([r.status, r.extended_once, r.verdict, r.verdict_in], ['extended', true, null, coachRun]);
  assert.equal(r.period_end, await v(`SELECT (current_date-20+21)::text v`), 'extended by its own length');
  assert.deepEqual([o.status, o.verdict_in, o.verdict_detail], ['running', null, null], 'a verdict note alone never concludes anything');
  assert.deepEqual([sp.status, sp.verdict_in], ['running', null], 'a second extension is not given');
  const created = await v('SELECT to_jsonb(e) v FROM social_review_experiments e WHERE proposed_in=$1', [coachRun]);
  assert.deepEqual([created.status, created.hypothesis, created.baseline.median, created.period_start], ['running', 'h2', 9, '2030-01-01']);
  assert.deepEqual((await c.query('SELECT post_id,pillar_key,pillar_source FROM social_post_facts WHERE post_id=ANY($1) OR post_id=$2 ORDER BY pillar_key NULLS LAST',
    [untagged, otherBrand])).rows.map(x => [x.pillar_key, x.pillar_source]), [['p2', 'model'], [null, null], [null, null]]);
  assert.deepEqual(await save(payload), { saved: true, concluded: 0, proposed: 0, tagged: 0 }, 'saving twice changes nothing');
  assert.deepEqual(await save(payload, await v('SELECT gen_random_uuid() v')), { saved: false });
  await assert.rejects(save({ experiments: [newExperiment, newExperiment, newExperiment, newExperiment] }), /INPUT_INVALID/);
  assert.equal((await c.query(`SELECT has_function_privilege('authenticated','publish_monitor_review_save_coach(uuid,uuid,jsonb)','EXECUTE') ok`)).rows[0].ok, false);
  report.checks.push('RC-3b: verdicts come from the saved pack (note added, second extension refused), experiments and tags written once under the lease');

  // Block D: the user edits a brand's pillars. Keys stay, a new pillar gets a never-used key, a deleted one sends its posts to 未分类.
  await c.query("UPDATE social_post_facts SET pillar_key='p1',pillar_source='user' WHERE post_id=$1", [untagged[1]]);
  await c.query(`UPDATE social_coach_profiles SET pillar_mix_target='{"p1":0.5,"p2":0.5}' WHERE business_id=$1`, [businesses.A]);
  const brandsListed = await svc('SELECT publish_monitor_coach_pillars($1) v', [sim]);
  assert.deepEqual(brandsListed.find(b => b.businessId === businesses.A).pillars.map(x => x.key), ['p1', 'p2']);
  // The page sends the list it read as the base; by default the saved one (an up-to-date page).
  const savedList = async business => ((await v('SELECT pillars v FROM social_coach_profiles WHERE business_id=$1', [business]))
    ?? (await svc('SELECT publish_monitor_coach_pillars($1) v', [sim])).find(b => b.businessId === business)?.pillars ?? [])
    .map(x => ({ key: x.key, name: x.name }));
  const savePillars = async (actor, business, list, base) => svc('SELECT publish_monitor_coach_pillars_save($1,$2,$3,$4) v',
    [actor, business, JSON.stringify(list), JSON.stringify(base ?? await savedList(business))]);
  const edited = await savePillars(sim, businesses.A, [{ key: 'p2', name: ' 改名b ' }, { key: null, name: '新方向' }]);
  assert.deepEqual(edited.removed, ['p1']);
  assert.deepEqual(edited.pillars.map(x => [x.key === 'p2' ? 'p2' : /^u[0-9a-f]{8}$/.test(x.key) ? 'new' : x.key, x.name, x.definition]),
    [['p2', '改名b', '改名b'], ['new', '新方向', '新方向']]);
  assert.deepEqual((await c.query('SELECT post_id,pillar_key FROM social_post_facts WHERE post_id=ANY($1) ORDER BY pillar_key NULLS LAST', [untagged]))
    .rows.map(x => x.pillar_key), ['p2', null], 'the renamed pillar keeps its post; the deleted one goes back to 未分类');
  const profileAfter = await v('SELECT to_jsonb(p) v FROM social_coach_profiles p WHERE business_id=$1', [businesses.A]);
  assert.deepEqual([profileAfter.pillars_source, profileAfter.pillar_mix_target], ['user', { p2: 0.5 }]);
  await assert.rejects(savePillars(sim, businesses.A, [{ key: 'p1', name: 'x' }]), /PILLAR_KEY_INVALID/, 'a deleted key cannot come back');
  await assert.rejects(savePillars(sim, businesses.A, [{ key: null, name: 'A' }, { key: null, name: 'a' }]), /PILLAR_NAME_DUPLICATE/);
  await assert.rejects(savePillars(sim, businesses.A, [{ key: null, name: '  ' }]), /PILLAR_NAME_INVALID/);
  await assert.rejects(savePillars(sim, businesses.A, Array.from({ length: 7 }, (_, i) => ({ key: null, name: `n${i}` }))), /INPUT_INVALID/);
  await assert.rejects(savePillars(gold, businesses.A, []), /BUSINESS_NOT_FOUND/);
  assert.deepEqual((await v('SELECT pillars v FROM social_coach_profiles WHERE business_id=$1', [businesses.A])).map(x => x.name), ['改名b', '新方向'],
    'a refused save changes nothing');
  await assert.rejects(savePillars(sim, businesses.A, [{ key: null, name: '读书 笔记' }, { key: null, name: '读书笔记' }]), /PILLAR_NAME_DUPLICATE/,
    'names title tagging cannot tell apart are one name');
  const kept = edited.pillars.find(x => x.key !== 'p2').key;
  // Another window saved meanwhile: a save built on the old list is refused instead of deleting that window's new pillar.
  const oldBase = await savedList(businesses.A);
  await savePillars(sim, businesses.A, [...oldBase, { key: null, name: '别的窗口加的' }]);
  await assert.rejects(savePillars(sim, businesses.A, oldBase.map(x => ({ ...x, name: `${x.name}改` })), oldBase), /PILLARS_CHANGED/);
  assert.ok((await savedList(businesses.A)).some(x => x.name === '别的窗口加的'), 'the other window\'s pillar is kept');
  await savePillars(sim, businesses.A, [{ key: kept, name: '新方向' }]);
  assert.equal(await v('SELECT pillar_mix_target v FROM social_coach_profiles WHERE business_id=$1', [businesses.A]), null,
    'a mix target with nothing left is no target');
  // Saving before the first review makes the same first-sight row the claim would (positioning version kept).
  await c.query('DELETE FROM social_coach_profiles WHERE business_id=$1', [businesses.B]);
  await savePillars(sim, businesses.B, [{ key: null, name: '只有一个' }]);
  assert.deepEqual(await v(`SELECT jsonb_build_array(p.strategy_version_id IS NOT DISTINCT FROM b.current_source_version_id,p.pillars_source,
    p.strategy_check_stages=(SELECT coalesce(jsonb_object_agg(project_id::text,stage),'{}') FROM opc_accounts
     WHERE actor_id=b.actor_id AND business_id=b.id AND erased_at IS NULL)) v
   FROM social_coach_profiles p JOIN opc_businesses b ON b.id=p.business_id WHERE p.business_id=$1`, [businesses.B]), [true, 'user', true]);
  assert.deepEqual((await c.query(`SELECT f,has_function_privilege(r,f,'EXECUTE') ok FROM unnest(ARRAY['anon','authenticated','service_role']) r,
   unnest(ARRAY['publish_monitor_coach_pillars(uuid)','publish_monitor_coach_pillars_save(uuid,uuid,jsonb,jsonb)',
    'publish_monitor_coach_extracted_pillars(uuid)']) f ORDER BY f,r`)).rows.map(x => x.ok),
  [false, false, false, false, false, true, false, false, true]);
  report.checks.push('block D: pillar edit keeps keys, new key never reused, deleted pillar untags its posts and leaves the mix target');

  // Block D race: a pillar save deleting a key and a coach save tagging a post with it run one after the other (shared lock in the
  // coach save), so no post is left on a deleted key.
  const keyB = (await v('SELECT pillars v FROM social_coach_profiles WHERE business_id=$1', [businesses.B]))[0].key;
  const postB = await v('SELECT post_id v FROM social_post_facts WHERE business_id=$1 AND pillar_key IS NULL LIMIT 1', [businesses.B]);
  assert.ok(keyB && postB, 'brand B has a pillar and an untagged post to race on');
  const raceToken = await v('SELECT gen_random_uuid() v');
  const raceRun = await v(`INSERT INTO social_review_runs(actor_id,business_id,period_start,status,runtime_request_id,lease_token,lease_expires_at,pack)
   VALUES($1,$2,current_date-600,'claimed',gen_random_uuid(),$3,now()+interval '1 hour','{"review":{"ledger":{"to_review":[]}}}') RETURNING id v`,
  [sim, businesses.B, raceToken]);
  const { Client } = createRequire(resolve(root, 'package.json'))('pg');
  const other = new Client({ connectionString: `postgres://postgres@${db.address}/perf` });
  await other.connect();
  try {
    await other.query('BEGIN'); await other.query('SET LOCAL ROLE service_role');
    await other.query('SELECT publish_monitor_coach_pillars_save($1,$2,$3,$4)', [sim, businesses.B, '[]', JSON.stringify(await savedList(businesses.B))]);
    let done = false;
    const tagging = svc('SELECT publish_monitor_review_save_coach($1,$2,$3) v', [raceRun, raceToken,
      JSON.stringify({ tags: [{ post_id: postB, pillar_key: keyB }] })]).then(x => { done = true; return x; });
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(done, false, 'the coach save waits for the pillar save');
    await other.query('COMMIT');
    assert.deepEqual(await tagging, { saved: true, concluded: 0, proposed: 0, tagged: 0 });
    assert.equal(await v('SELECT pillar_key v FROM social_post_facts WHERE post_id=$1', [postB]), null);
  } finally { await other.end(); }
  report.checks.push('block D race: a coach save tagging a key being deleted waits, then tags nothing');

  // Migration 0496: the review list names each review's cadence and brand, and its notices name the period.
  const listed = async () => (await svc('SELECT publish_monitor_reviews($1) v', [sim])) ?? [];
  const brandName = await v('SELECT name v FROM opc_businesses WHERE id=$1', [businesses.A]);
  const skipped = (cadence, business, days, reason) => v(`INSERT INTO social_review_runs(actor_id,business_id,cadence,period_start,status,
   skip_reason,runtime_request_id,finished_at) VALUES($1,$2,$3,current_date-$4::int,'skipped',$5,gen_random_uuid(),now()) RETURNING id v`,
  [sim, business, cadence, days, reason]);
  const monthlyEnded = await skipped('monthly', businesses.A, 500, 'RUNTIME_ENDED');
  const quarterlyBalance = await skipped('quarterly', businesses.A, 501, 'BALANCE_LOW');
  const weeklyPlain = await skipped('weekly', null, 502, 'RUNTIME_ENDED');
  const byId = new Map((await listed()).map(r => [r.id, r]));
  assert.deepEqual([byId.get(monthlyEnded).cadence, byId.get(monthlyEnded).businessName], ['monthly', brandName]);
  assert.equal(byId.get(monthlyEnded).notice, '本月复盘生成未完成，这一期已结束，下一期会正常安排。');
  assert.equal(byId.get(quarterlyBalance).notice, '余额不足，未复盘');
  assert.deepEqual([byId.get(weeklyPlain).cadence, byId.get(weeklyPlain).businessName], ['weekly', null]);
  assert.equal(byId.get(weeklyPlain).notice, '本周复盘生成未完成，这一周已结束，下周会正常安排。', 'weekly notices read as before');
  report.checks.push('0496: the review list returns cadence and brand name; monthly notices name the month, weekly ones are unchanged');

  // Erasure: counted, and removed with their parents.
  const before = await v('SELECT publish_monitor_erasure_remaining($1) v', [sim]);
  const rows = await v(`SELECT (SELECT count(*) FROM social_post_facts WHERE actor_id=$1)+(SELECT count(*) FROM social_post_diagnostics
   WHERE actor_id=$1)+(SELECT count(*) FROM social_review_experiments WHERE actor_id=$1) v`, [sim]);
  assert.ok(Number(rows) > 0);
  await c.query('DELETE FROM social_metric_snapshots WHERE actor_id=$1', [sim]);
  await c.query('DELETE FROM social_posts WHERE actor_id=$1', [sim]);
  await c.query('DELETE FROM social_review_runs WHERE actor_id=$1', [sim]);
  assert.equal(Number(await v(`SELECT (SELECT count(*) FROM social_post_facts WHERE actor_id=$1)+(SELECT count(*)
   FROM social_post_diagnostics WHERE actor_id=$1)+(SELECT count(*) FROM social_review_experiments WHERE actor_id=$1) v`, [sim])), 0);
  assert.ok(Number(await v('SELECT publish_monitor_erasure_remaining($1) v', [sim])) < Number(before));
  assert.deepEqual((await c.query(read('packages/db/tests/erasure-coverage-audit.sql'))).rows, []);
  report.checks.push('new rows are counted by erasure_remaining, cascade away with posts and runs, and pass the coverage audit');

  // Reapply and rollback.
  const fingerprint = read('packages/db/tests/baseline/fingerprint.sql');
  const catalog = fingerprint.slice(0, fingerprint.indexOf('-- FINAL')) + 'SELECT jsonb_object_agg(k,d ORDER BY k) v FROM grouped;';
  const built = await v(catalog);
  // 0457, then the publish-monitor migrations after it (0463, 0477 redefine its claim and step): the pair replays to the same catalog.
  for (const path of laterRedefinitions('0457')) await c.query(replaySql(path)); // 0457 itself is not replayable after batch F (its rollback names the old run tables)
  assert.deepEqual(await v(catalog), built);
  const grants = await c.query(`SELECT f,r,has_function_privilege(r,f,'EXECUTE') ok FROM unnest(ARRAY[
   'publish_monitor_review_claim(integer)','publish_monitor_settle_facts(integer)','publish_monitor_review_pack_rows(uuid,uuid,integer)',
   'publish_monitor_erasure_remaining(uuid)']) f,unnest(ARRAY['authenticated','service_role']) r ORDER BY 1,2`);
  assert.deepEqual(grants.rows.map(r => r.ok), [false, false, false, true, false, true, false, true]);
  report.checks.push('reapplying the later migrations changes no schema; functions are service-role only (the 0457 rollback went with the old tables)');
} catch (error) {
  report.failed = String(error.stack ?? error); process.exitCode = 1;
} finally {
  await db.close(); console.log(JSON.stringify(report, null, 1));
}
