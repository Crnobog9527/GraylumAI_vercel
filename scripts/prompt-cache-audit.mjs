#!/usr/bin/env node
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// 只读复核：按链路统计 staging 真实回执的缓存读 / 写 / 全价占比（PROMPT-CACHE-ALL，Owner 2026-10-27）。
// 不连接数据库，只读取保存好的查询结果：
//
//   node scripts/prompt-cache-audit.mjs --sql [天数]            # 打印查询
//   supabase db query --linked -o json "$(node scripts/prompt-cache-audit.mjs --sql 3)" > <快照.json>
//   node scripts/prompt-cache-audit.mjs <快照.json>
//
// 压测桩及模拟回执（provider_id 以 gen-load- 或 gen-sim- 开头）单独一行，不计入真实占比。
// 目标：定位导师（phase skill）和自由对话（phase ordinary）的缓存读占输入 ≥ 50%。
import { readFile } from 'node:fs/promises';

export const TARGET_READ_SHARE = 0.5;
export const TARGET_PHASES = ['skill', 'ordinary'];

export function auditSql(days = 3) {
  const window = Number.isSafeInteger(Number(days)) && Number(days) > 0 ? Number(days) : 3;
  // Receipt evidence can retain malformed provider fields. Reject non-integers before casting,
  // including out-of-range digit strings. A missing value makes the group's corresponding total unknown.
  const tokens = key => `case when (c.usage->>'${key}') ~ '^[0-9]{1,15}$' then (c.usage->>'${key}')::bigint end`;
  // 0505 retired bill2_receipts. Match turn_admin_usage_days model attribution and preserve unknown counters.
  return `with raw_calls as (
  select coalesce(t.policy->'models'->>(c.model_id::text), t.policy->>'model', 'unknown') as model,
    case t.kind when 'mentor' then 'skill' when 'chat' then 'ordinary' else t.kind end as phase,
    (c.provider_id like 'gen-load-%' or c.provider_id like 'gen-sim-%') as loadtest,
    ${tokens('inputTokens')} as inputs, ${tokens('cachedTokens')} as reads,
    ${tokens('cacheCreationTokens')} as writes, c.actual_usd
  from public.turn_calls c join public.turns t on t.id = c.turn_id and t.actor_id = c.actor_id
  where c.dispatched_at > now() - interval '${window} days' and c.status in ('ok','unusable')
    and c.call_kind = 'model' and not c.cost_pending and c.provider_id is not null
), checked as (
  select *, coalesce(reads, 0) + coalesce(writes, 0) <= inputs as valid from raw_calls
), settled as (
  select model, phase, loadtest, inputs, actual_usd,
    case when valid then reads end as reads, case when valid then writes end as writes
  from checked
)
select model, phase, loadtest, count(*)::int as calls,
  case when count(inputs)=count(*) then sum(inputs) end as input_tokens,
  case when count(reads)=count(*) then sum(reads) end as cached_tokens,
  case when count(writes)=count(*) then sum(writes) end as cache_write_tokens,
  case when count(actual_usd)=count(*) then sum(actual_usd) end as cost_usd,
  case when count(reads)=count(*) and count(writes)=count(*)
    then count(*) filter (where reads=0 and writes=0) end as calls_without_cache
from settled group by 1, 2, 3 order by cost_usd desc`;
}

function counter(value) {
  if (!['number', 'string'].includes(typeof value) || !String(value).trim()) return null;
  return Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
}
function tokensFromSnapshot(value) {
  const n = counter(value);
  return Number.isSafeInteger(n) ? n : null;
}
const total = values => values.includes(null) ? null : values.reduce((a, b) => a + b, 0);

export function parseSnapshot(text) {
  const arrayStart = text.indexOf('[');
  const objectStart = text.indexOf('{');
  const data = arrayStart !== -1 && (objectStart === -1 || arrayStart < objectStart)
    ? JSON.parse(text.slice(arrayStart, text.lastIndexOf(']') + 1))
    : JSON.parse(text.slice(objectStart, text.lastIndexOf('}') + 1));
  const rows = Array.isArray(data) ? data : data.rows;
  if (!Array.isArray(rows)) throw new Error('快照里没有 rows 列表');
  return rows.map(row => {
    const inputTokens = tokensFromSnapshot(row.input_tokens);
    const reads = tokensFromSnapshot(row.cached_tokens);
    const writes = tokensFromSnapshot(row.cache_write_tokens);
    const valid = inputTokens != null && (reads ?? 0) + (writes ?? 0) <= inputTokens;
    return {
      model: String(row.model ?? ''), phase: String(row.phase ?? ''),
      loadtest: row.loadtest === true || row.loadtest === 'true' || row.loadtest === 't',
      calls: counter(row.calls), inputTokens,
      cachedTokens: valid ? reads : null, cacheWriteTokens: valid ? writes : null,
      costUsd: counter(row.cost_usd), callsWithoutCache: valid ? counter(row.calls_without_cache) : null,
    };
  });
}

const share = (part, whole) => (whole > 0 && part != null ? part / whole : null);

/** One line per real (non-load-test) model × phase, plus the load-test total, plus the verdict per target phase. */
export function summarize(rows) {
  const real = rows.filter((row) => !row.loadtest);
  const loadtest = rows.filter((row) => row.loadtest);
  const lines = real.map((row) => ({
    model: row.model, phase: row.phase, calls: row.calls, inputTokens: row.inputTokens, costUsd: row.costUsd,
    readShare: share(row.cachedTokens, row.inputTokens), writeShare: share(row.cacheWriteTokens, row.inputTokens),
    fullPriceShare: row.cachedTokens == null || row.cacheWriteTokens == null ? null
      : share(row.inputTokens - row.cachedTokens - row.cacheWriteTokens, row.inputTokens),
    callsWithoutCache: row.callsWithoutCache,
  }));
  const verdicts = TARGET_PHASES.map((phase) => {
    const anthropic = real.filter((row) => row.phase === phase && row.model.startsWith('anthropic/'));
    const input = total(anthropic.map(row => row.inputTokens));
    const cached = total(anthropic.map(row => row.cachedTokens));
    return { phase, calls: total(anthropic.map(row => row.calls)), readShare: share(cached, input),
      pass: input > 0 && share(cached, input) >= TARGET_READ_SHARE };
  });
  const excluded = { calls: total(loadtest.map(row => row.calls)),
    costUsd: total(loadtest.map(row => row.costUsd)) };
  return { lines, verdicts, excluded };
}

export function render(summary) {
  const money = value => value == null ? '缺少数据' : value.toFixed(2);
  const pct = (value) => value == null ? '缺少数据' : `${(value * 100).toFixed(1)}%`;
  const out = ['模型 | 阶段 | 次数 | 输入 token | 读占比 | 写占比 | 全价占比 | 无缓存次数 | 花费 USD'];
  for (const line of summary.lines) {
    out.push([line.model, line.phase || '(空)', line.calls ?? '缺少数据', line.inputTokens ?? '缺少数据', pct(line.readShare), pct(line.writeShare),
      pct(line.fullPriceShare), line.callsWithoutCache ?? '缺少数据', money(line.costUsd)].join(' | '));
  }
  out.push('');
  for (const verdict of summary.verdicts) {
    const status = verdict.readShare == null ? '缺少数据' : verdict.pass ? '达标' : '未达标';
    out.push(`${verdict.phase}（Anthropic，${verdict.calls} 次）：缓存读占输入 ${pct(verdict.readShare)}，目标 ≥ ${pct(TARGET_READ_SHARE)}：${status}`);
  }
  out.push(`已排除压测桩合成回执：${summary.excluded.calls} 次，标称 ${money(summary.excluded.costUsd)} USD（含模拟回执，未计入实际花费）`);
  return out.join('\n');
}

async function main(argv) {
  if (argv[0] === '--sql') { console.log(auditSql(argv[1])); return 0; }
  if (!argv[0]) { console.error('用法：node scripts/prompt-cache-audit.mjs --sql [天数] | <快照.json>'); return 2; }
  const summary = summarize(parseSnapshot(await readFile(argv[0], 'utf8')));
  console.log(render(summary));
  return summary.verdicts.every((verdict) => verdict.pass) ? 0 : 1;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  process.exitCode = await main(process.argv.slice(2));
}
