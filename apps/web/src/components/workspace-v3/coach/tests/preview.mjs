/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// A loopback-only, in-memory test fixture. No Next routes, login, provider, or database.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';

const path = file => fileURLToPath(new URL(file, import.meta.url));
const require = createRequire(import.meta.url);

async function bundle() {
  const { build } = await import(pathToFileURL(createRequire(require.resolve('vitest/package.json')).resolve('vite')).href);
  const result = await build({ configFile: false, logLevel: 'error', envFile: false, publicDir: false,
    define: { 'process.env.NODE_ENV': '"development"' }, oxc: { jsx: { runtime: 'automatic' } },
    resolve: { alias: { '@': path('../../../../') } },
    build: { write: false, minify: false, lib: { entry: path('preview.jsx'), name: 'Preview', formats: ['iife'] } },
  });
  const { output } = Array.isArray(result) ? result[0] : result;
  const js = output.find(item => item.type === 'chunk').code;
  const css = output.filter(item => item.fileName.endsWith('.css')).map(item => item.source).join('\n');
  return { js, css };
}

const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>了解你 · 本机模拟</title><style>
*{box-sizing:border-box}body,p,h2{margin:0}body{font:14px/1.6 system-ui,sans-serif;color:#262626}
button,textarea,select{font:inherit;color:inherit;background:none;border:none;padding:0}button{cursor:pointer}
#test{padding:10px 16px;background:#fcf6e8;display:flex;flex-wrap:wrap;align-items:center;gap:14px;font-size:13px}
#test :is(button,select){padding:4px 9px;background:white;border:1px solid #dedede;border-radius:8px}
</style><link rel="stylesheet" href="/test.css"><div id="root"></div><script src="/test.js"></script></html>`;

const fields = { goal:'账号目标', track:'赛道与内容', audience:'想吸引的人', platforms:'平台', benchmarks:'对标',
  resources:'时间和限制', assets:'已有条件' };
const step = 'about';
function fixture() {
  const id = { actor: randomUUID(), draftId: randomUUID(), projectId: randomUUID(), roundId: randomUUID(),
    sessionId: randomUUID(), businessId: randomUUID() };
  const gate = { actor:id.actor, moduleId:randomUUID(), stepId:step, registration:'local-coach' };
  const info = { schema:Object.entries(fields).map(([id,title]) => ({ id,title,required:true })), values:{}, meta:{} };
  const state = { version:0, reviewVersion:0, valid:false };
  const view = { activeTurn:null, lastTurn:null, messages:[], calls:[] };
  const draft = { ...id, moduleId:gate.moduleId, positionBusinessId:id.businessId, mode:'mentor',
    snapshot:{state:'draft', steps:{ [step]:state }}, information:{[step]:info} };
  const stats = { posts:0, saves:0, confirms:0 };
  let started = false;
  const reply = async (data, res, end, scenario) => {
    if (view.activeTurn || state.valid || data.coach.version !== state.version) return end({ error:'TURN_MENTOR_DENIED' },403);
    const turnId = ++stats.posts;
    view.activeTurn = { turnId, state:'running' };
    res.writeHead(200, { 'content-type':'text/event-stream' });
    const emit = event => { if (!res.destroyed) res.write('data: ' + JSON.stringify(event) + '\n\n'); };
    emit({ type:'opened', turnId });
    const text = data.text;
    const option = data.answer?.optionIndex;
    const saved = view.messages.at(-1);
    if (data.answer && (data.answer.sourceSeq !== saved?.seq || (option != null && JSON.parse(saved.content).card?.options[option] !== text))) {
      view.activeTurn = null;
      emit({ type:'error', code:'TURN_ANSWER_SOURCE_DENIED', turnId });
      return res.end();
    }
    const opening = text === 'HOST_OPEN_CURRENT_QUESTION';
    const choice = '你打算先在哪个平台做？';
    const changes = {};
    let message = '先说说你希望这个账号帮你做什么？';
    let card = null;
    if (!opening) {
      message = '想拍的内容和你经营的生意可能不同。你最想让人看到什么？';
      if (text.includes('烘焙') && text.includes('周末')) {
        Object.assign(changes, {goal:'增加周末订单',assets:'在杭州经营烘焙店',resources:'每周三小时，不露脸'});
        message = '先围绕周末订单。教程吸引的可能是想自己动手的人。最近几笔订单是为了什么场合？';
      }
      if (text.includes('家长')) {
        changes.audience = '给孩子订生日蛋糕的家长';
        message = '当天能不能送还要看你的实际安排。' + choice;
        card = {question:choice, options:['Instagram','TikTok','YouTube','X'], recommended:null, message, recommendationReason:null};
      }
      if (data.answer) {
        changes.platforms = text;
        message = '选这个平台是因为顾客会在那里找你吗？';
      }
      if (text === '改成 TikTok') changes.platforms = 'TikTok';
      if (text.includes('没连账号')) message = '未获取播放量，不能当成零。';
      if (text.includes('两小时')) {
        changes.resources = '每周两小时，不露脸';
        message = '按两小时安排。你最愿意拍哪款产品？';
      }
      if (text.includes('没有对标')) changes.benchmarks = '暂时没有对标';
      if (text.startsWith('请接着问我')) message = text.slice(5,-4) + '，有什么具体的例子吗？';
    }
    await wait(scenario === 'slow' ? 6000 : 250);
    for (let i=0; i<message.length; i+=5) {
      emit({ type:'text', delta:message.slice(i,i+5) });
      await wait(55);
    }
    emit({ type:'step', id:'notes', tool:'other', state:'running' });
    if (scenario === 'lost') res.end();
    await wait(scenario === 'slow' ? 4200 : 650);
    view.activeTurn = null;
    if (scenario === 'limit') {
      view.lastTurn = { turnId, closeKind:'failed', failureCode:'STOP_LOSS_REACHED' };
      emit({ type:'error', turnId, code:'STOP_LOSS_REACHED' });
    } else {
      if (scenario !== 'notes') for (const [field,value] of Object.entries(changes)) {
        const next = { value, nature:'fact', status:'provisional' };
        if (info.meta[field]?.source === 'user') info.meta[field].suggestion = { ...next, executionId:randomUUID(), hash:randomUUID() };
        else {
          info.values[field] = next;
          info.meta[field] = {source:'capture',basis:'user_statement'};
        }
        state.version++;
      }
      const body = JSON.stringify({ format:'agent-turn.v1', message, card, roundId:id.roundId, stepId:step });
      const pair = { turnId, requestId:data.requestId };
      view.messages.push({ ...pair, seq:view.messages.length+1, role:'user', content:text },
        { ...pair, seq:view.messages.length+2, role:'assistant', content:body });
      view.lastTurn = { turnId, closeKind:'completed', failureCode:null };
      emit({type:'result', turnId, body, kindResult:{result:scenario === 'notes' ? 'invalid_output' : 'applied'}});
    }
    if (!res.writableEnded) res.end();
  };
  return async (url,data,res,end,scenario) => {
    switch (url.pathname) {
      case '/state': return end({id,started,stats});
      case '/access': return end(scenario === 'denied' ? null : { ...gate, bound:started ? { ...id, version:state.version,
        openQuestions:info.values.platforms?.value ? [] : ['你打算先在哪个平台做？'], confirmed:state.valid } : null });
      case '/start': started = true; return end(id);
      case '/read': return end(draft);
      case '/api/turn': return data ? reply(data,res,end,scenario)
        : end({...view,messages:view.messages.filter(m=>m.seq>Number(url.searchParams.get('afterSeq'))).slice(0,50)});
    }
    if (state.valid || data?.expectedVersion !== state.version || view.activeTurn) return end({},409);
    if (url.pathname === '/confirm') {
      state.valid = true;
      state.body = data.body;
      stats.confirms++;
    } else if (url.pathname === '/save') {
      stats.saves++;
      for (const [k,v] of Object.entries(data.values)) {
        if (v.value !== (info.values[k]?.value ?? '') || v.status !== (info.values[k]?.status ?? 'unknown')) {
          info.values[k] = v;
          info.meta[k] = {source:'user'};
        }
      }
    } else if (url.pathname === '/resolve') {
      const suggestion = info.meta[data.fieldId]?.suggestion;
      if (!suggestion || suggestion.hash !== data.hash) return end({},409);
      if (data.action === 'accept') info.values[data.fieldId] = suggestion;
      delete info.meta[data.fieldId].suggestion;
    } else return end({},404);
    state.version++;
    return end({ok:true,draft});
  };
}

export async function preview(port = 0) {
  const {js,css} = await bundle();
  let run = fixture();
  const server = createServer(async (req,res) => {
    const base = '127.0.0.1:' + server.address().port;
    if (req.headers.host !== base || (req.headers.origin && req.headers.origin !== 'http://' + base)) return res.writeHead(403).end();
    const url = new URL(req.url,'http://' + base);
    res.setHeader('cache-control','no-store');
    res.setHeader('content-security-policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'");
    if (url.pathname === '/') return res.writeHead(200,{'content-type':'text/html;charset=utf-8'}).end(html);
    if (url.pathname === '/test.js') return res.writeHead(200,{'content-type':'text/javascript'}).end(js);
    if (url.pathname === '/test.css') return res.writeHead(200,{'content-type':'text/css'}).end(css);
    const end = (body,status=200) => res.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify(body));
    if (!req.headers['x-fixture']) return end({},403);
    try {
      let raw = '';
      for await (const part of req) raw += part;
      if (url.pathname === '/reset' && req.method === 'POST') { run = fixture(); return end({}); }
      await run(url,raw && JSON.parse(raw),res,end,req.headers['x-fixture']);
    } catch { if (!res.headersSent) end({},400); else res.end(); }
  });
  await new Promise((resolve,reject) => server.once('error',reject).listen(port,'127.0.0.1',resolve));
  return server;
}
if (process.argv[1] === path('preview.mjs')) {
  const server = await preview(17611);
  console.log('本机模拟 http://127.0.0.1:' + server.address().port);
}
