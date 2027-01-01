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

// --task-sql prints read-only, snapshot-local aliases. Do not combine ranks from independent exports.
// Old turns lack task attribution. Never infer it from timing, model names, messages or a successful close.
export function taskSql() {
  // The price freezes the requested endpoint, not proof of which provider executed the request.
  // Mentor turns can have both maps and a primary price. Never lend it to a missing map entry.
  return `with evidence as (
  select t.actor_id,t.id,t.policy,t.close_kind,t.charged_credits,t.absorbed_credits,t.opened_at,
    c.seq,c.status,c.call_kind,c.cost_pending,c.actual_usd,c.nominal_usd,c.dispatched_at,c.provider_id,c.usage,
    c.model_id::text as mid,
    t.policy->'models'->(c.model_id::text) as mapped_model,
    t.policy->'pricings'->(c.model_id::text) as mapped_price,
    t.policy->'models' is not null or t.policy->'pricings' is not null as has_maps
  from public.turns t left join public.turn_calls c on c.actor_id=t.actor_id and c.turn_id=t.id
), attributed as (
  select *,
    case when call_kind='decision' then usage->'model'
      when call_kind='model' and has_maps then mapped_model
      when call_kind='model' and mid=policy->>'modelId' then policy->'model' end as model_name,
    case
      when call_kind <> 'model' then null
      when has_maps and mid=policy->>'modelId' and (
        policy->'model' is distinct from mapped_model or
        policy->'pricing'->'endpointTag' is distinct from mapped_price->'endpointTag') then null
      when has_maps then mapped_price
      when mid=policy->>'modelId' then policy->'pricing'
    end as price
  from evidence
)
select dense_rank() over(order by actor_id)::text actor, id::text turn,
    case when nullif(policy->>'taskId','') is not null then
      dense_rank() over(order by actor_id,policy->>'taskId')::text end task,
    policy->>'taskKind' category,policy->>'taskOutcome' outcome,close_kind,
    case when jsonb_typeof(model_name)='string' then model_name #>> '{}' end model,
    case
      when call_kind='model' and jsonb_typeof(model_name)='string' and (model_name #>> '{}') <> ''
        and jsonb_typeof(price->'endpointTag')='string'
        and (price->>'endpointTag') ~ '^[a-z0-9][a-z0-9._/-]{0,127}$'
        then 'frozen:' || (price->>'endpointTag')
      -- One receipt can cover several tool subcalls. Keep its cost once, and label only a unanimous route.
      when call_kind='tool' and jsonb_typeof(usage->'results')='array' and jsonb_typeof(usage->'vendors')='array' then
        (select case when cast(count(*) as text)=usage->>'subcalls' and jsonb_array_length(usage->'vendors')=1
          and count(value->>'route')=count(*) and min(value->>'route')=max(value->>'route')
          and ((usage->'vendors'->>0='parallel' and min(value->>'route') in ('parallel:search:fast','parallel:search:advanced'))
            or (usage->'vendors'->>0='firecrawl' and min(value->>'route')='firecrawl:scrape:markdown')
            or (usage->'vendors'->>0='tikhub' and min(value->>'route') ~ '^/[a-z0-9_]+/[a-zA-Z0-9_/-]{1,100}$'))
          then 'tool:' || min(value->>'route') end from jsonb_array_elements(usage->'results'))
    end route,policy->>'cacheState' temperature,
    charged_credits charged,absorbed_credits absorbed,seq,status,call_kind kind,
    cost_pending pending,actual_usd::text actual,nominal_usd::text nominal,
    to_char(opened_at at time zone 'UTC','YYYY-MM') as opened_month,
    to_char(dispatched_at at time zone 'UTC','YYYY-MM') as month,
    case when provider_id is not null then dense_rank() over(order by provider_id)::text end provider,
    bool_or(provider_id like 'gen-sim-%' or provider_id like 'gen-load-%')
      over(partition by actor_id,id) simulated,
    usage->>'inputTokens' input,usage->>'cachedTokens' read,usage->>'cacheCreationTokens' as write,
    usage->>'outputTokens' output,usage->>'reasoningTokens' reasoning
  from attributed order by actor_id,id,seq;`;
}

// Unidentified tools and decisions can finish settlement with status unknown and no supplier amount.
const pending = r => [true,'true','t'].includes(r.pending) || ['dispatched','identified'].includes(r.status)
  || (r.status==='unknown' && ![false,'false','f'].includes(r.pending));
const free = r => ['not_sent','no_charge_402','rejected'].includes(r.status);
const simulated = r => [true,'true','t'].includes(r.simulated) || /^gen-(sim|load)-/.test(r.provider);
const key = (...parts) => JSON.stringify(parts);
function groups(rows,by) {
  const out = new Map();
  for (const row of rows) {
    const id = by(row);
    if (!out.has(id)) out.set(id,[]);
    out.get(id).push(row);
  }
  return [...out.values()];
}

// Match numeric(20,12), including tiny calls that would disappear when rounded to cents.
function amount(value) {
  if (!/^\d+(\.\d{1,12})?$/.test(String(value))) return null;
  const [whole,fraction=''] = String(value).split('.');
  return BigInt(whole + fraction.padEnd(12,'0'));
}
function moneySum(values) {
  const digits = values.reduce((sum,n)=>sum+n,0n).toString().padStart(13,'0');
  return (digits.slice(0,-12)+'.'+digits.slice(-12)).replace(/\.?0+$/,'');
}
function costs(rows, gaps=[]) {
  let missing=gaps.reduce((n,g)=>n+g.count,0), outstanding=0;
  const known=[], nominal=[];
  for (const r of rows) {
    if (r.seq == null) { missing++; continue; }
    if (pending(r)) { outstanding++; continue; }
    const actual = amount(r.actual) ?? (free(r) ? 0n : null);
    if (actual === null) missing++;
    else known.push(actual);
    nominal.push(amount(r.nominal) ?? (free(r) ? 0n : null));
  }
  return { knownUsd:known.length ? moneySum(known) : null, missing, pending:outstanding,
    actualUsd:missing || outstanding ? null : moneySum(known),
    nominalUsd:gaps.length || outstanding || nominal.length !== rows.length || nominal.includes(null) ? null : moneySum(nominal) };
}

function cacheEvidence(rows,synthetic) {
  let covered=0, inputs=0, reads=0, writes=0;
  const calls = rows.filter(r=>r.seq != null && r.kind !== 'tool' && !free(r));
  for (const r of calls) {
    const [input,read,write] = [r.input,r.read,r.write].map(tokensFromSnapshot);
    if (synthetic || [input,read,write].includes(null) || !input || read+write>input) continue;
    covered++; inputs+=input; reads+=read; writes+=write;
  }
  return { covered, calls:calls.length, readShare:inputs ? reads/inputs : null, writeShare:inputs ? writes/inputs : null,
    fullPriceShare:inputs ? (inputs-reads-writes)/inputs : null };
}

// A gap is not a receipt. Count it once per turn, without inventing a route, price or dispatch month.
function sequenceGaps(attempts) {
  const gaps=[];
  let next=1, previousMonth=attempts[0].opened_month;
  for (const r of attempts) {
    if (r.seq==null) continue;
    if (r.seq>next) gaps.push({count:r.seq-next,from:previousMonth ?? r.month,to:r.month});
    next=r.seq+1;
    previousMonth=r.month;
  }
  return gaps;
}

// A missing call between dispatches on either side of midnight can affect both UTC months.
function monthly(turns) {
  const byMonth=Map.groupBy(turns.flatMap(t=>t.attempts),r=>r.month);
  const gaps=turns.flatMap(t=>t.gaps);
  for (const gap of gaps) if (!byMonth.has(gap.from)) byMonth.set(gap.from,[]);
  return [...byMonth].map(([month,rows])=>({utc:month??null,...costs(rows,
    gaps.filter(g=>month===g.from || month===g.to || (month>g.from && month<g.to)))}));
}

export function taskAudit(rows) {
  if (!Array.isArray(rows) || rows.some(r=>!r.actor || !r.turn)) throw new Error('缺少轮次归属');
  const turns=groups(rows,r=>key(r.actor,r.turn)).map(receipts=>{
    const attempts=groups(receipts,r=>r.seq==null ? null : Number(r.seq)).map(copies=>{
      // A reconciled record replaces its earlier pending version. Never add a replay as another attempt.
      const settled=copies.filter(r=>!pending(r));
      const last=(settled.length ? settled : copies).at(-1);
      if (settled.some(r=>r.status!==last.status || r.actual!==last.actual || r.provider!==last.provider))
        return {...last,pending:true};
      return last;
    }).map(r=>{
      if (r.seq==null) return r;
      const seq=Number(r.seq);
      if (!Number.isSafeInteger(seq) || seq<1) throw new Error('调用序号无效');
      return {...r,seq};
    }).sort((a,b)=>a.seq-b.seq);
    const row=attempts.at(-1);
    const category=row.task && ['title','script','diagnosis'].includes(row.category) ? row.category : 'unassigned';
    return { row,category,attempts,gaps:sequenceGaps(attempts),source:receipts.some(simulated)?'simulation':'real',duplicates:receipts.length-attempts.length };
  });
  const tasks=groups(turns,t=>key(t.source,t.row.actor,t.category,t.category==='unassigned'?t.row.turn:t.row.task));
  const detail=tasks.map((batch,index)=>{
    const {source,category}=batch[0];
    const receipts=batch.flatMap(t=>t.attempts);
    const attempts=receipts.filter(r=>r.seq!=null);
    const credits=column=>total(batch.map(t=>tokensFromSnapshot(t.row[column])));
    const providers=attempts.filter(r=>r.provider).map(r=>r.provider);
    const outcomes=batch.map(t=>t.row.outcome).filter(x=>['adopted','abandoned','invalid','ended'].includes(x));
    return { number:index+1, source, category, outcome:outcomes.at(-1)??'unknown', turns:batch.length,
      charged:credits('charged'), absorbed:credits('absorbed'), attempts:attempts.length, notSent:attempts.filter(r=>r.status==='not_sent').length,
      failed:attempts.filter(r=>r.status==='unusable').length,duplicates:batch.reduce((n,t)=>n+t.duplicates,0),
      providerRepeats:providers.length-new Set(providers).size,...costs(receipts,batch.flatMap(t=>t.gaps)),cache:cacheEvidence(receipts,source==='simulation'),
      callsByRoute:groups(attempts,r=>key(r.kind,r.model,r.route,r.temperature)).map(group=>{
        const [r]=group;
        return { kind:r.kind,model:r.model??null,route:r.route??null,temperature:r.temperature??'unknown',
          attempts:group.length,...costs(group),cache:cacheEvidence(group,source==='simulation') };
      }),
      months:monthly(batch) };
  });
  // Retain failed and abandoned attempts in the numerator. Do not count a closed turn as a successful task.
  const categories=groups(detail,t=>key(t.source,t.category)).map(batch=>{
    const done=batch.filter(t=>t.outcome==='adopted').length;
    const complete=batch.every(t=>t.actualUsd!==null);
    const amounts=batch.map(t=>t.actualUsd===null ? null : amount(t.actualUsd)).filter(n=>n!==null);
    const known=batch.map(t=>amount(t.knownUsd)).filter(n=>n!==null);
    const ordered=amounts.toSorted((a,b)=>a<b?-1:a>b?1:0);
    const subtotal=known.length ? moneySum(known) : null;
    return {source:batch[0].source, category:batch[0].category, tasks:batch.length, adopted:done,
      knownUsd:subtotal, actualUsd:complete ? subtotal : null,
      perAdoptedUsd:complete && done && batch.every(t=>t.outcome!=='unknown') ? Number(subtotal)/done : null,
      p95Usd:complete ? moneySum([ordered[Math.ceil(ordered.length*0.95)-1]]) : null };
  });
  const months=groups(turns,t=>t.source).flatMap(batch=>monthly(batch).map(m=>({source:batch[0].source,...m})));
  return { tasks:detail,categories,months };
}

async function main(argv) {
  if (argv[0] === '--task-sql') { console.log(taskSql()); return 0; }
  if (argv[0] === '--tasks' && argv[1]) {
    const data=JSON.parse(await readFile(argv[1],'utf8'));
    const rows=data.rows ?? data;
    const local=argv.includes('--simulated');
    console.log(JSON.stringify(taskAudit(local ? rows.map(row=>({...row,simulated:true})) : rows),null,2));
    return 0;
  }
  if (argv[0] === '--sql') { console.log(auditSql(argv[1])); return 0; }
  if (!argv[0]) { console.error('用法：node scripts/prompt-cache-audit.mjs --sql [天数] | <快照.json> | --task-sql | --tasks <逐笔.json> [--simulated]'); return 2; }
  const summary = summarize(parseSnapshot(await readFile(argv[0], 'utf8')));
  console.log(render(summary));
  return summary.verdicts.every((verdict) => verdict.pass) ? 0 : 1;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  process.exitCode = await main(process.argv.slice(2));
}
