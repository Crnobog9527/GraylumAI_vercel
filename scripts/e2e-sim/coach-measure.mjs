/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Never persist message content, IDs, data URLs or provider headers. Count UTF-8, not JS characters.
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const fields = ['global','current','detail','history'];
// Match the fixture only inside the returned data, never in a query, history or model text.
function readEvidence(message) {
  try {
    const data = JSON.parse(message.content);
    if (data.kind === 'unavailable') return 'unavailable';
    if (data.kind === 'library_search' && data.hits.some(hit => hit.excerpt.includes('SIM_LIBRARY_BODY'))) return 'library';
    if (data.kind === 'my_posts' && data.posts.some(post => post.title_excerpt.includes('SIM_POST_TITLE'))) return 'posts';
  } catch { /* Other tools can return plain text. */ }
  return 'other';
}

export function measureRequest(raw) {
  const payload = JSON.parse(raw);
  const messages = payload.messages ?? [];
  const user = messages.findLastIndex(m => m.role === 'user');
  const parts = { instructions:0, global:0, current:0, detail:0, history:0, input:0, images:0,
    definitions:0, results:0, calls:0, labels:0 };
  const text = (value, kind) => {
    if (typeof value !== 'string') return;
    let remaining = bytes(value) - 2;
    // These delimiters exist only in synthetic fixtures. Escaping happens inside the final message string.
    for (const [whole,name,body] of value.matchAll(/\[sim:(global|current|detail|history)\]([\s\S]*?)\[\/sim\]/g)) {
      const size = bytes(body)-2;
      remaining -= bytes(whole)-2;
      parts[kind === 'history' ? 'history' : name] += size;
      parts.labels += bytes(whole)-2-size;
    }
    parts[kind] += remaining;
  };
  if (payload.questions) parts.instructions += bytes(payload.questions);
  if (payload.state?.user_message) text(payload.state.user_message,'input');
  messages.forEach((m,index) => {
    const kind = ['system','developer'].includes(m.role) ? 'instructions' : m.role === 'tool' ? 'results'
      : index < user ? 'history' : index === user ? 'input' : 'calls';
    if (m.tool_calls) parts.calls += bytes(m.tool_calls);
    if (Array.isArray(m.content)) {
      for (const block of m.content) {
        if (block.type === 'image_url') parts.images += bytes(block);
        else if (block.text) text(block.text,kind);
        else parts[kind] += bytes(block);
      }
    } else text(m.content,kind);
  });
  if (payload.tools) parts.definitions = bytes(payload.tools);
  const total = Buffer.byteLength(raw);
  const envelope = total - Object.values(parts).reduce((a,b)=>a+b,0);
  if (envelope < 0 || JSON.stringify(payload) !== raw) throw new Error('Unexpected simulation serialization');
  const reads=messages.filter(m => m.role === 'tool').map(readEvidence);
  return { total, parts:{...parts,envelope}, forbidden:JSON.stringify(payload).includes('SIM_OUT_OF_SCOPE'),
    toolResults:reads.length,reads };
}

// Projections of unconnected features only. Use the same JSON string and outer request escaping as the simulated transport.
export function projection(candidates, selected, base, limit, reserved=0) {
  const wrap = parts => JSON.stringify({...base,messages:[...base.messages,...Object.entries(parts).map(([k,v]) =>
    ({role:'system',content:'[sim:'+k+']'+JSON.stringify(v)+'[/sim]'}))]});
  const kept = {}, raw = {}, increments = {};
  let previous = Buffer.byteLength(wrap(kept));
  const required = previous;
  for (const key of fields) {
    if (Object.hasOwn(candidates,key)) raw[key] = bytes(candidates[key]);
    if (!selected.includes(key) || !Object.hasOwn(candidates,key)) continue;
    kept[key] = candidates[key];
    const next = Buffer.byteLength(wrap(kept));
    increments[key] = next-previous;
    previous = next;
  }
  const report = measureRequest(wrap(kept));
  const remaining = limit == null ? null : limit-reserved-report.total;
  return { ...report, source:'candidate', required, reserved, remaining, blocked:remaining !== null && remaining<0 ? 'budget' : null,
    raw, increments, omitted:Object.keys(raw).filter(k=>!Object.hasOwn(kept,k)) };
}

// Boundary probes, not production records or new limits. A JSON string including its quotes occupies exactly n bytes.
const fill = n => '面'.repeat(Math.floor((n-2)/3))+'a'.repeat((n-2)%3);
export function oldAccount(base) {
  const items = (n,kind) => Array.from({length:n},(_,i)=>({kind, platform:i%2?'youtube':'instagram',
    date:i%2?'2025-12-31':'2026-01-01', text:'第'+(i+1)+'条：'+ '对照创作和复盘的差异，保留可核实的证据。'.repeat(3)}));
  const global = { positioning:'烘焙课程', audience:'初学者', schedule:items(12,'排期'), trials:items(12,'试验'), lessons:items(20,'经验') };
  const history = Array.from({length:30},()=>({question:'跨年怎么做？',answer:'展示"配方"与成品。\n'.repeat(10)}));
  const current = { title:'开店第一课', audience:global.audience, brief:fill(24000), script:fill(16000) };
  const detail = {content:fill(16000),business:fill(14000),comparison:items(20,'对照')};
  const all = {global,current,detail,history};
  const run = (data,selected=fields) => projection(data,selected,base,90000);
  const compact = { ...global,schedule:12,trials:12,lessons:20 };
  const recent = history.slice(-2);
  const local = { title:current.title,brief:current.brief,audience:current.audience };
  return {
    full:run(all), counts:run({...all,global:compact}), recent:run({...all,history:recent}),
    section:run({...all,detail:{content:detail.content}}), fewer:run({...all,detail:{...detail,comparison:detail.comparison.slice(0,2)}}),
    strategy:run({...all,detail:fill(52000)},['detail']),
    diagnosis:run({...all,global,history:recent},['global','history']),
    title:run({...all,global:compact,current:local,history:recent},['global','current','history']),
    chapter:run({...all,global:compact,current:local,detail:{content:detail.content},history:recent}),
    script:run({...all,global:compact,history:recent},['global','current','history'])
  };
}

if (process.argv[1] && import.meta.url === new URL('file://'+process.argv[1]).href) {
  console.log(JSON.stringify(oldAccount({messages:[{role:'user',content:'检查本期表现'}]}),null,2));
}
