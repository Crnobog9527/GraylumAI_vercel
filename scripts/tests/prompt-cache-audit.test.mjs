/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditSql, parseSnapshot, render, summarize, TARGET_PHASES } from '../prompt-cache-audit.mjs';

const snapshot = JSON.stringify([
  { model: 'anthropic/claude-sonnet-5.5', phase: 'skill', loadtest: true, calls: 1888, input_tokens: 14712132,
    cached_tokens: 0, cache_write_tokens: 0, cost_usd: '35.88', calls_without_cache: 1888 },
  { model: 'anthropic/claude-sonnet-5.5', phase: 'skill', loadtest: false, calls: 126, input_tokens: 3425748,
    cached_tokens: 1579592, cache_write_tokens: 1147424, cost_usd: '4.86', calls_without_cache: 0 },
  { model: 'anthropic/claude-sonnet-5.5', phase: 'ordinary', loadtest: 'f', calls: 82, input_tokens: 593001,
    cached_tokens: 0, cache_write_tokens: 0, cost_usd: '1.62', calls_without_cache: 82 },
  { model: 'openai/gpt-6-luna', phase: 'attached_organizer', loadtest: false, calls: 87, input_tokens: 344247,
    cached_tokens: 109810, cache_write_tokens: 234176, cost_usd: '0.05', calls_without_cache: 0 },
]);

test('the query flags load-test receipts and counts only settled calls', () => {
  const sql = auditSql(3);
  assert.match(sql, /gen-load-%/);
  assert.match(sql, /c.status in \('ok','unusable'\)/);
  assert.match(sql, /not c.cost_pending/);
  assert.match(sql, /interval '3 days'/);
  assert.match(auditSql('oops'), /interval '3 days'/);
  assert.match(auditSql(7), /interval '7 days'/);
});

test('load-test rows are excluded from every share and reported separately', () => {
  const summary = summarize(parseSnapshot(snapshot));
  assert.equal(summary.lines.length, 3);
  assert.equal(summary.excluded.calls, 1888);
  assert.ok(Math.abs(summary.excluded.costUsd - 35.88) < 1e-9);
  const skill = summary.lines.find((line) => line.phase === 'skill');
  assert.ok(Math.abs(skill.readShare - 1579592 / 3425748) < 1e-12);
  assert.ok(Math.abs(skill.writeShare - 1147424 / 3425748) < 1e-12);
  assert.ok(Math.abs(skill.fullPriceShare - (3425748 - 1579592 - 1147424) / 3425748) < 1e-12);
});

test('the verdict compares each target phase of Anthropic models with the 50% read target', () => {
  const summary = summarize(parseSnapshot(snapshot));
  assert.deepEqual(summary.verdicts.map((verdict) => [verdict.phase, verdict.pass]), [['skill', false], ['ordinary', false]]);
  assert.deepEqual(TARGET_PHASES, ['skill', 'ordinary']);
  const better = summarize(parseSnapshot(snapshot).map((row) =>
    row.phase === 'skill' && !row.loadtest ? { ...row, cachedTokens: 2600000, cacheWriteTokens: 300000 } : row));
  assert.equal(better.verdicts[0].pass, true);
  assert.equal(better.verdicts[1].pass, false);
  const text = render(better);
  assert.match(text, /skill（Anthropic，126 次）：缓存读占输入 75\.9%，目标 ≥ 50\.0%：达标/);
  assert.match(text, /已排除压测桩合成回执：1888 次/);
});

test('accepts the CLI output wrapped in log lines', () => {
  const rows = parseSnapshot('Using workdir /tmp\n' + snapshot + '\nA new version is available');
  assert.equal(rows.length, 4);
  assert.equal(rows[0].loadtest, true);
  assert.equal(rows[2].loadtest, false);
});

test('uses current settled model calls and excludes both simulation sources', () => {
  const sql = auditSql();
  assert.doesNotMatch(sql, /bill2_calls|bill2_receipts/);
  assert.match(sql, /turn_calls/);
  assert.match(sql, /gen-sim-%/);
  assert.match(sql, /t.actor_id = c.actor_id/);
  assert.match(sql, /'mentor' then 'skill'/);
  assert.match(sql, /'chat' then 'ordinary'/);
});

test('missing read evidence cannot grant a pass even when the known sample is above target', () => {
  const one = { phase: 'skill', model: 'anthropic/one', input_tokens: 100, cached_tokens: 99, calls: 1 };
  const summary = summarize(parseSnapshot(JSON.stringify([one, { ...one, model: 'anthropic/two', input_tokens: 1, cached_tokens: null }])));
  assert.equal(summary.verdicts[0].pass, false);
  assert.match(render(summary), /缺少数据/);
});

test('guards provider token casts and refuses malformed read evidence', () => {
  for (const field of ['inputTokens', 'cachedTokens', 'cacheCreationTokens']) {
    assert.ok(auditSql().includes(`case when (c.usage->>'${field}') ~ '^[0-9]{1,15}$' then (c.usage->>'${field}')::bigint end`));
  }
  for (const value of ['broken', true, '9999999999999999999999', -1, 1.5]) {
    const row = { phase: 'ordinary', model: 'anthropic/sample', input_tokens: 2, cached_tokens: value, calls: 1 };
    const summary = summarize(parseSnapshot(JSON.stringify([row])));
    assert.equal(summary.verdicts[1].readShare, null);
    assert.equal(summary.verdicts[1].pass, false);
  }
});

test('impossible cache shares never certify a phase or display negative costs', () => {
  for (const [reads, writes] of [[101, 0], [0, 101], [60, 41], [200, null]]) {
    const bad = { model: 'anthropic/test', phase: 'skill', calls: 1, input_tokens: 100, cached_tokens: reads, cache_write_tokens: writes };
    const report = summarize(parseSnapshot(JSON.stringify([bad])));
    assert.equal(report.lines[0].fullPriceShare, null);
    assert.equal(report.verdicts[0].pass, false);
  }
  assert.match(auditSql(), /coalesce\(reads, 0\) \+ coalesce\(writes, 0\) <= inputs/);
});
