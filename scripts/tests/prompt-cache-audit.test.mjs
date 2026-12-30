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

test('task evidence counts attempts once, credits once per turn, and separates unknowns from known costs',async()=>{
  const { taskAudit, taskSql }=await import('../prompt-cache-audit.mjs');
  assert.match(taskSql(),/left join public.turn_calls/i);
  const row={actor:'a',turn:'10',seq:1,task:'1',category:'title',provider:'a1',month:'2026-12',
    status:'ok',actual:'0.1',nominal:'0.2',charged:5,absorbed:2,input:30,read:10,write:3,kind:'model'};
  const data=[row,row,{...row,seq:2,provider:'a2',kind:'tool',actual:'0.2',status:'unusable'},
    {...row,turn:'11',month:'2027-01',provider:'a3',pending:true,actual:null},
    {...row,turn:'12',category:'script',task:'2',actual:null,provider:null},
    {...row,turn:'13',category:'diagnosis',task:'3',status:'not_sent',provider:null,actual:null},
    {...row,turn:'14',task:null,provider:'a4',actual:'0.09'},
    {...row,turn:'15',task:'4',provider:'gen-sim-1',actual:'10'}];
  const r=taskAudit(data);
  const t=r.tasks.find(t=>t.category==='title' && t.source==='real');
  assert.equal(t.actualUsd,null);
  assert.equal(t.knownUsd,'0.3');
  assert.equal(t.pending,1);
  assert.equal(t.duplicates,1);
  assert.equal(t.attempts,3);
  assert.equal(t.charged,10);
  assert.equal(t.absorbed,4);
  assert.equal(t.months.length,2);
  assert.equal(t.cache.readShare,1/3);
  assert.equal(r.tasks.find(t=>t.category==='script').missing,1);
  assert.equal(r.tasks.find(t=>t.category==='diagnosis').notSent,1);
  assert.equal(r.tasks.find(t=>t.source==='simulation').cache.readShare,null);
  assert.equal(r.tasks.find(t=>t.category==='unassigned').knownUsd,'0.09');
  const fixed=taskAudit([...data,{...data[3],pending:false,actual:'0.05'}]);
  assert.equal(fixed.tasks[0].actualUsd,'0.35');
  assert.equal(fixed.tasks[0].pending,0);
});

test('different users, missing rows, provider reuse and contradictory cache counters stay explicit',async()=>{
  const { taskAudit }=await import('../prompt-cache-audit.mjs');
  const row={actor:'a',turn:'1',seq:1,category:'title',task:'1',status:'ok',actual:'0.000000000001',
    input:10,read:9,write:4,provider:'p',kind:'model'};
  const result=taskAudit([row,{...row,actor:'b',seq:null,provider:null},{...row,seq:2}]);
  assert.equal(result.tasks.length,2);
  assert.equal(result.tasks[0].providerRepeats,1);
  assert.equal(result.tasks[0].cache.readShare,null);
  assert.equal(result.tasks[0].knownUsd,'0.000000000002');
  assert.equal(result.tasks[1].missing,1);
  assert.equal(result.tasks[1].actualUsd,null);
});

test('total investment per adopted script includes abandoned and failed attempts but never simulated spend',async()=>{
  const {taskAudit}=await import('../prompt-cache-audit.mjs');
  const r={actor:1,category:'script',task:1,turn:1,seq:1,actual:'0.5',kind:'model',status:'ok',outcome:'adopted'};
  const report=taskAudit([r,{...r,turn:2,task:2,status:'unusable',outcome:'abandoned',actual:'0.1'},
    {...r,turn:3,task:3,simulated:true,actual:'15'}]);
  assert.equal(report.categories[0].perAdoptedUsd,0.6);
  assert.equal(report.categories[0].p95Usd,'0.5');
  assert.equal(report.categories[1].source,'simulation');
});

test('reconciles separate title, script and diagnosis tasks with synthetic attempts across New Year',async()=>{
  const {taskAudit}=await import('../prompt-cache-audit.mjs');
  const base={actor:1,turn:1,seq:1,task:'one',kind:'decision',actual:'0.0001',status:'ok',month:'2026-12',simulated:true};
  const rows=['title','script','diagnosis'].flatMap((category,i)=>{
    const first={...base,category,turn:i+1,task:String(i+1)};
    return [first,{...first,seq:2,kind:'model',actual:'0.04'},{...first,seq:3,kind:'tool',actual:'0.001',month:'2027-01'}];
  });
  const result=taskAudit(rows);
  assert.deepEqual(result.tasks.map(t=>t.actualUsd),['0.0411','0.0411','0.0411']);
  assert.deepEqual(result.months.map(t=>t.actualUsd),['0.1203','0.003']);
  assert.ok(result.tasks.every(t=>t.outcome==='unknown' && t.source==='simulation'));
});

const charge={actor:'a',turn:'t',category:'diagnosis',task:'d',outcome:'adopted',seq:1,kind:'model',
  actual:'0.01',nominal:'0.02',month:'2026-12',status:'ok',charged:0,absorbed:1};

for (const kind of ['tool','decision']) test(kind+' settlement without a price is missing, even after a refund',async()=>{
  const {taskAudit}=await import('../prompt-cache-audit.mjs');
  const open={...charge,kind,seq:2,status:'unknown',pending:true,actual:null,nominal:null,charged:5};
  const closed={...open,pending:false,charged:0};
  const before=taskAudit([charge,open]);
  assert.equal(before.tasks[0].pending,1);
  assert.equal(before.tasks[0].missing,0);
  const result=taskAudit([charge,closed,open]);
  for(const item of [result.tasks[0],result.months[0],result.tasks[0].months[0]]){
    assert.equal(item.pending,0);
    assert.equal(item.missing,1);
    assert.equal(item.knownUsd,'0.01');
    assert.equal(item.actualUsd,null);
  }
  assert.equal(result.tasks[0].charged,0);
  assert.equal(result.categories[0].perAdoptedUsd,null);
  assert.equal(taskAudit([charge,{...closed,status:'rejected',kind:'model'}]).tasks[0].actualUsd,'0.01');
});

for(const seqs of [[2],[1,3],[3,3,1],[2,5]]) test('incomplete call sequence '+seqs.join(','),async()=>{
  const {taskAudit}=await import('../prompt-cache-audit.mjs');
  const records=seqs.map(seq=>({...charge,seq}));
  const r=taskAudit(records);
  const count=new Set(seqs).size;
  assert.equal(r.tasks[0].duplicates,seqs.length-count);
  for(const item of [r.tasks[0],r.tasks[0].months[0],r.months[0]]){
    assert.equal(item.missing,Math.max(...seqs)-count);
    assert.equal(item.knownUsd,String(count/100));
    assert.equal(item.actualUsd,null);
    assert.equal(item.nominalUsd,null);
  }
  assert.equal(r.categories[0].actualUsd,null);
  assert.equal(r.categories[0].perAdoptedUsd,null);
  const fixed=taskAudit([...records,...Array.from({length:Math.max(...seqs)},(_,i)=>({...charge,seq:i+1}))]);
  assert.equal(fixed.tasks[0].missing,0);
  assert.equal(fixed.categories[0].perAdoptedUsd,Math.max(...seqs)/100);
  assert.equal(fixed.months[0].actualUsd,String(Math.max(...seqs)/100));
});

test('a gap across New Year affects both possible months, not a different turn in February',async()=>{
  const {taskAudit}=await import('../prompt-cache-audit.mjs');
  const result=taskAudit([charge,{...charge,seq:3,month:'2027-01'}, {...charge,turn:'u',month:'2027-02'}]);
  assert.equal(result.tasks[0].missing,1);
  assert.deepEqual(result.months.map(r=>r.actualUsd),[null,null,'0.01']);
  assert.deepEqual(result.tasks[0].months.map(r=>r.actualUsd),[null,null,'0.01']);
  assert.equal(result.tasks[0].knownUsd,'0.03');
});

test('a missing first dispatch can predate the first exported month; distinct turns restart at 1',async()=>{
  const {taskAudit}=await import('../prompt-cache-audit.mjs');
  const later={...charge,turn:'u',seq:'2',opened_month:'2026-12',month:'2027-01'};
  const missing=taskAudit([charge,later,{...later,seq:2}]);
  assert.equal(missing.tasks[0].missing,1);
  assert.equal(missing.tasks[0].duplicates,1);
  assert.equal(missing.tasks[0].knownUsd,'0.02');
  assert.deepEqual(missing.months.map(m=>m.actualUsd),[null,null]);
  const repaired=taskAudit([charge,later,{...charge,turn:'u'}]);
  assert.deepEqual(repaired.months.map(m=>m.actualUsd),['0.02','0.01']);
  assert.equal(repaired.categories[0].perAdoptedUsd,0.03);
});

test('a refunded model with confirmed supplier expense keeps its actual cost and zero user charge',async()=>{
  const {taskAudit}=await import('../prompt-cache-audit.mjs');
  const settled={...charge,status:'unusable',nominal:'0',pending:false};
  const result=taskAudit([{...charge,actual:null,status:'unknown',pending:true,charged:5},settled,settled]);
  const [item]=result.tasks;
  assert.equal(item.pending,0);
  assert.equal(item.charged,0);
  assert.equal(item.missing,0);
  assert.equal(item.nominalUsd,'0');
  assert.equal(item.actualUsd,'0.01');
});
