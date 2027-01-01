/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { writeFileSync } from 'node:fs';
import { chromium, expect as ui, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab } from '../../__tests__/workspace-test-harness';

// Use the app components and actual query cache. Only the HTTP answers are synthetic.
// No credentials, database or vendor. Every reload recovers the simulated server in this tab.
const entry = String.raw`
import { createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { httpLink } from '@trpc/client';
import { trpc } from '@/trpc/client';
import { AccountReads, useAccountReads } from '@/components/workspace-v3/account-reads';
import { PositionEdits } from '@/components/workspace-v3/position-start/edits';
import { GoalTargetProvider } from '@/components/workspace-v3/position-start/goal-target';
import { PositionStart } from '@/components/workspace-v3/position-start';
import workspace from '@/components/workspace-v3/workspace-v3.module.css';
import { GoalCanvas } from '@/components/workspace-v3/goal-canvas';
import { stepBody } from '@/components/opc/capture-state';
import '@/app/globals.css';
const id=n=>'42000000-0000-4000-8000-'+String(n).padStart(12,'0');
const actor=id(1),businessId=id(2),draftId=id(3),sessionId=id(4),projectId=id(5),roundId=id(6),moduleId=id(7),version=id(8);
const identity={actor,businessId,draftId,sessionId,projectId,roundId};
const params=new URLSearchParams(location.search);
const stepIds=['about','diagnosis','strategy'];
const fields=[
  {goal:'增加周末订单',track:'展示蛋糕制作过程',audience:'本地家长',platforms:'YouTube',assets:'有自己的店铺',benchmarks:'参考同城店铺',resources:'每周三小时'},
  {feasibility:'聚焦周末取货',platform_choice:'选择 YouTube',benchmark_findings:'展示从下单到取货的过程'},
  {positioning:'为本地家长定制蛋糕',profile_kit:'周末蛋糕店',first_month:'每周一条',offer:'到店自提'}
];
const titles=['目标','方向','受众','平台','已有条件','参考','时间','诊断','推荐平台','对标发现','定位','账号名称与简介','首月安排','服务'];
const labels=Object.fromEntries(fields.flatMap(f=>Object.keys(f)).map((k,i)=>[k,titles[i]]));
const initial=params.has('report')?3:params.has('third')?2:params.has('second')?1:0;
const shared=params.get('shared')?'coach-test:'+params.get('shared'):null;
const snapshot=()=>JSON.parse((shared?localStorage.getItem(shared):sessionStorage.fixture)||'null');
let state=snapshot()||{created:!!initial||params.has('first'),count:initial,filled:params.has('ready')?initial+1:initial,posts:[],confirms:[],messages:[],
  qualified:params.has('unfinished')?0:params.has('ready')?(params.has('short')?1:3):initial===3?3:0,finalized:false,report:null,finals:0,edited:{},edits:[0,0,0],revision:1};
const save=()=>{sessionStorage.fixture=JSON.stringify(state);if(shared)localStorage.setItem(shared,sessionStorage.fixture)};
if(params.has('reconfirmed') && state.active?.coachPause){state.reconfirmed=true;save()}
const transaction=fn=>shared?navigator.locks.request(shared,()=>{state=snapshot()||state;return fn()}):fn();
const data={platforms:[{role:'main',platform:'YouTube'}],topics:[{title:'周末生日蛋糕怎么订',forWhom:'家长',tests:'取货流程'}],
  content:{pillars:['周末预订']},summary:'周末给本地家长做生日蛋糕'};
const body='## 定位建议\n周末给本地家长做生日蛋糕。\n\n## 执行方案\n本周拍摄一次取货过程。';
const draft=()=>{
  const map=f=>Object.fromEntries(stepIds.map((s,i)=>[s,f(i)]));
  return {...identity,moduleId,mode:'mentor',positionBusinessId:businessId,
    information:map(i=>({schema:Object.keys(fields[i]).map(id=>({id,title:labels[id],required:true})),meta:i===0&&state.correction?{resources:{suggestion:{value:'每周两小时',status:'provisional',nature:'fact',executionId:id(85),hash:'h'}}}:{ },
      values:state.edited[i]??(i>=state.filled?{}:Object.fromEntries(Object.entries(fields[i]).map(([id,value])=>[id,{value,status:'provisional',nature:'fact'}])))})),
    stepConfirmation:map(i=>({stepConfirmed:i<state.count,requiredComplete:i<state.filled,stepReady:i<state.filled&&i>=state.count,needsLookFieldIds:[]})),
    snapshot:{state:state.finalized?'published':'draft',steps:map(i=>({valid:i<state.count,version:(i<state.count?2:i<state.filled?1:0)+state.edits[i]+(state.reconfirmed&&i===0?2:0),reviewVersion:state.reconfirmed&&i===1?2:0})),
      workflow:{reportGeneration:true,steps:stepIds.map((id,i)=>({id,title:id,dependsOn:i?[stepIds[i-1]]:[]})).reverse()}},
    report:state.finalized?{available:true,id:version,report:{generatedReport:{data:{data}}}}:undefined};
};
const facts={businessId,asOf:'2026-12-30T00:00:00Z',today:'2026-12-30',stage:null,goals:[],connections:[],waiting:[],undated:[],daysFrom:'2026-12-30',days:[],publications:[],slots:[],lessons:[],tries:[]};
const doc=()=>({executionId:state.report.requestId,body:state.body||body,revision:state.revision,manuallyEdited:!!state.body,bodyHash:String(state.revision).repeat(64),candidate:true,finalized:state.finalized,
  choices:{positionBusinessId:params.has('brand')?businessId:null,taken:[],accounts:[{projectId:id(9),name:'周末蛋糕店',platform:'youtube',revision:1,uiRevision:1}]},
  ...(state.finalized?{destinationId:id(9),versionId:version,next:{draftId,sourceVersionId:version}}:{})});
const api=(path,input)=>{
  const stepId=stepIds[Math.min(state.count,2)];
  const cycle=state.cycle||0;
  const shortfall={rounds:state.qualified?2:0,qualified:state.qualified,card:state.qualified===1||(state.choice&&!params.has('nocard'))?{cardId:id(81+cycle),required:3,offeredQualified:1,
    offeredRounds:2,confirmationId:state.choice?id(90+cycle):null,choice:state.choice||null,chosenQualified:state.choice?1:null}:null};
  switch(path){
    case 'getUserProfile':return {id:actor};
    case 'getEntitlements':return {level:'pro'};
    case 'businesses':return state.created?[{businessId,isArchived:false,drafts:[identity],name:'周末蛋糕店',
      currentSourceVersionId:state.finalized?(params.has('changed')?id(99):version):null}]:[];
    case 'summary':return state.facts||facts;
    case 'acceptGoals':
      state.facts={...facts,goals:input.goals.map(g=>({...g,version:1})),stage:{...input.stage,id:id(42),revision:1,planRevision:0}};
      save();return {};
    case 'saveSlots':
      state.facts.stage.planRevision++;
      state.facts.slots=input.changes.map(c=>({...c.slot,id:c.slotId,workItemId:null,state:'open',revision:1}));
      save();return {};
    case 'access':return {enabled:true,actor};
    case 'catalog':return [];
    case 'coachAccess':return state.finalized?null:{actor,moduleId,registration:'coach',stepId,stepIds,minimum:3,
      bound:state.created?{...identity,confirmed:state.count===3,version:draft().snapshot.steps[stepId].version,openQuestions:[]}:null};
    case 'start':state.created=true;save();return identity;
    case 'read':return draft();
    case 'information':
      if(params.has('savefail'))throw Error('save refused');
      if(input.stepId!==stepId||input.expectedVersion!==draft().snapshot.steps[stepId].version)throw Error('stale');
      state.edited[state.count]=input.values;state.edits[state.count]++;
      if(params.has('serverclose')&&state.active?.coachPause?.preview===''){
        state.last={rootRequestId:params.has('wrongroot')?crypto.randomUUID():state.held.requestId,turnId:state.active.turnId,settlement:'done',closeKind:'failed',failureCode:'coach_step_changed'};
        state.savedClose={...state.last,delivered:false};
        state.held=null;state.active=null;state.finished=(state.finished||0)+1;
      }
      save();return {};
    case 'captureResolve':
      if(input.stepId!=='about'||input.fieldId!=='resources'||!state.correction)throw Error('wrong correction');
      if(input.action==='accept'){
        state.edited[0]=draft().information.about.values;
        state.edited[0].resources.value='每周两小时';state.edits[0]+=2;state.count=0;
      }
      state.correction=false;save();return {};
    case 'confirmStep':{
      const prior=draft();
      if(stepId!==input.stepId||input.expectedVersion!==prior.snapshot.steps[stepId].version||Object.keys(input.upstream).length!==state.count||stepIds.slice(0,state.count).some(k=>input.upstream[k]!==prior.snapshot.steps[k].version))throw Error('scope');
      state.count++;state.confirms.push(input.stepId);save();
      const next=draft();next.snapshot.steps[stepId].body=stepBody(prior.information[stepId].schema,input.values);
      return {ok:true,draft:next};
    }
    case 'shortfall':return shortfall;
    case 'chooseShortfall':state.choice=input.choice;save();return {...shortfall.card,choice:input.choice,confirmationId:id(90+cycle),chosenQualified:1};
    case 'cards':return {items:!params.has('keywords')||state.filled<2?[]:Array.from({length:cycle+1},(_,i)=>({kind:'keywords',cardId:id(44+i),minSelect:1,maxSelect:3,
      options:[{id:id(45),text:'生日蛋糕'}],confirmationId:state.keyword||i<cycle?id(46+i):null,items:state.keyword||i<cycle?['生日蛋糕']:null}))};
    case 'confirmCard':state.keyword=true;save();return {kind:'keywords',cardId:id(44+cycle),confirmationId:id(46+cycle),items:['生日蛋糕']};
    case 'benchmarks':return {items:Array.from({length:state.qualified},(_,i)=>({account:'sample'+i,platform:'youtube',qualified:true,
      displayName:'模拟烘焙店'+(i+1),category:null,postsAnalyzed:24+i,followers:16000+i*1000,medianViews:null,postsPerWeek:null,engagementRate:null,
      lastPublishedAt:'2026-12-27T00:00:00Z',refs:{followers:['sample'+i+'#1'],lastPublishedAt:['sample'+i+'#2']},fetchedAt:'2026-12-28T00:00:00Z'}))};
    case 'unfinishedRound':return state.count===1&&state.filled===2&&!state.qualified?{discoveryId:id(47),executionId:id(48),replies:1}:null;
    case 'reportAvailable':return {enabled:true,priceCredits:350};
    case 'reportPreflight':return {...shortfall,required:3,canGenerate:state.qualified>=3||state.choice==='generate'};
    case 'positionPreview':
    case 'positionPublish':{
      const {change}=input;
      if(input.businessId!==businessId||change.action!=='publish'||change.executionId!==state.report.requestId||
        change.bodyHash!==doc().bodyHash||change.revision!==state.revision)throw Error('wrong source');
      if(path==='positionPreview')return {businessId,revision:1,enabled:true,accounts:[],fields:[],history:[],goals:[],drafts:[],
        proposal:{body:doc().body},previewHash:'a'.repeat(64)};
      if(input.previewHash!=='a'.repeat(64))throw Error('invalid preview');
      state.finalized=true;state.finals++;save();return {requestId:input.requestId};
    }
    case 'reportDocument':return doc();
    case 'reportSave':
      if(input.executionId!==state.report.requestId||input.expectedRevision!==state.revision)throw Error('stale report');
      state.revision++;state.body=input.body;save();return doc();
    case 'reportFinalize':
      if(params.has('finalfail'))throw Error('unreachable');
      if(input.executionId!==state.report.requestId||input.expectedRevision!==state.revision||input.expectedBodyHash!==doc().bodyHash||input.target.projectId!==id(9))throw Error('wrong target');
      state.finalized=true;state.finals++;save();return doc();
    default:throw Error('unexpected call '+path);
  }
};
const json=data=>new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});
window.fetch=async (url,init)=>{
  if(init?.body&&params.has('sendlag'))await new Promise(r=>setTimeout(r,900));
  return transaction(()=>{
  if(!navigator.onLine)throw new TypeError('offline');
  const address=new URL(url,location.href);
  const writing=state.report&&Date.now()<state.finishAt;
  if(address.pathname==='/api/turn/report'){
    sessionStorage.reportReads=String(Number(sessionStorage.reportReads||0)+1);
    return json({report:writing?{...state.report,delivered:false,body:null,state:'running',settlement:'pending'}:state.report});
  }
  if(address.pathname!=='/api/turn')throw Error('unexpected transport');
  if(!init?.body&&state.resumed&&params.has('resumereadfail')&&!state.lostRead){
    state.lostRead=true;save();throw Error('resume read unavailable');
  }
  if(!init?.body&&state.last?.settlement==='pending'){
    state.checks++;
    if(state.checks>=Number(params.get('checks')||5))state.last.settlement='done';
    save();
  }
  if(!init?.body&&state.active?.coachPause&&!state.savedClose&&(params.has('nodetails')||params.has('pausereadfail')&&!state.missed)){
    state.missed=true;save();return json({activeTurn:{...state.active,coachPause:undefined},lastTurn:null,messages:state.messages,calls:[]});
  }
  if(!init?.body&&params.has('editedopening')&&state.failures&&state.last?.failureCode){
    const match=JSON.parse(address.searchParams.get('match')||'null');
    const prior=state.posts[0];
    const matchedClose=match?.rootRequestId===prior.requestId&&match.knownTurnId===1&&prior.text==='HOST_OPEN_CURRENT_QUESTION'
      ?{...state.last,rootRequestId:prior.requestId,closeKind:'failed',delivered:false}:null;
    return json({activeTurn:null,lastTurn:state.last,matchedClose,messages:state.messages,calls:[]});
  }
  if(!init?.body&&params.has('editedchoice')&&(state.failures||state.resumed)&&state.last?.failureCode&&!state.active){
    const match=JSON.parse(address.searchParams.get('match')||'null');
    const prior=state.posts[1];
    const matchedClose=match?.rootRequestId===prior.requestId&&(match.knownTurnId===2||match.knownTurnId===state.last.turnId)&&
      (match.version===prior.coach.version||match.confirmationId===prior.requestId)
      ?{...state.last,rootRequestId:prior.requestId,closeKind:'failed',delivered:false}:null;
    return json({activeTurn:null,lastTurn:state.last,matchedClose,messages:state.messages,calls:[]});
  }
  if(!init?.body&&params.has('later')&&state.savedClose&&(state.active||state.last.turnId!==state.savedClose.turnId)){
    const match=JSON.parse(address.searchParams.get('match')||'null');
    const matchedClose=match?.rootRequestId===state.savedClose.rootRequestId&&(!match.knownTurnId||match.knownTurnId===state.savedClose.turnId)?state.savedClose:null;
    return json({activeTurn:state.active||null,lastTurn:{...state.last,closeKind:'completed'},messages:state.messages,calls:[],matchedClose});
  }
  if(!init?.body)return json({activeTurn:writing?{state:'running',turnId:state.report.turnId}:state.active||null,lastTurn:state.last||null,messages:state.messages,calls:[]});
  let input=JSON.parse(init.body);
  if(input.kind==='finishChangedCoach'){
    const prior=state.held, turnId=input.turnId;
    if(!prior||state.active?.turnId!==turnId||prior.sessionId!==input.sessionId||input.coach.stepId!==prior.stepId||
      (!state.reconfirmed&&state.count===stepIds.indexOf(prior.stepId)&&draft().snapshot.steps[prior.stepId].version===prior.coach.version))
      return new Response(null,{status:403});
    if(params.has('missed')&&!state.omitted){state.omitted=true;save();throw Error('not sent')}
    const message=state.active.coachPause.preview;
    if(message){
      const content=JSON.stringify({format:'agent-turn.v1',roundId,stepId:prior.stepId,message,card:null});
      const pair={turnId,requestId:prior.requestId};
      state.messages.push({...pair,role:'user',content:prior.text,seq:turnId*2-1},{...pair,role:'assistant',content,seq:turnId*2});
    }
    state.last={rootRequestId:prior.requestId,turnId,settlement:'done',closeKind:message?'completed':'failed',failureCode:message?'turn_reply_cut':'coach_step_changed'};
    state.held=null;state.active=null;state.finished=(state.finished||0)+1;save();
    if(params.has('finishlost'))throw Error('lost response');
    return json({ok:true});
  }
  state.posts.push(input);
  const turnId=state.posts.length;
  const stream=(...events)=>new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''));
  const pause=params.get('pause');
  const resuming=input.kind==='resume';
  if(resuming){
    const before=state.held;
    if(!before||input.resumeOf!==state.active?.turnId||input.sessionId!==before.sessionId||
      input.coach.moduleId!==moduleId||input.coach.stepId!==before.stepId||input.coach.version!==draft().snapshot.steps[before.stepId].version||
      Object.keys(before.coach).some(k=>before.coach[k]!==input.coach[k])){
      save();return new Response(JSON.stringify({error:'TURN_MENTOR_DENIED'}),{status:403});
    }
    if(params.has('empty')&&!state.funded){save();return stream({type:'error',code:'TURN_INSUFFICIENT_CREDITS'})}
    input={...before,requestId:input.requestId,rootRequestId:before.requestId};
    state.active=null;state.held=null;state.resumed=(state.resumed||0)+1;
    if(params.has('resumefail')||params.has('resumeunknown')){
      const code=params.get('resumefail')||'STOP_LOSS_REACHED';
      state.last=params.has('resumeunknown')?null:{rootRequestId:before.requestId,turnId,settlement:'done',closeKind:'failed',failureCode:code.toLowerCase()};
      save();
      return stream({type:'opened',turnId},...(state.last?[{type:'error',turnId,code}]:[]));
    }
  }
  const card=input.text?.startsWith('我确认了这些关键词')||input.text==='我选择继续找对标账号'||input.text?.startsWith('我选择先用现有的');
  const search=input.text==='继续搜索对标账号';
  if(params.has('laterpause')&&!resuming&&input.text==='另一页也暂停'||
    !state.pausedOnce&&input.kind==='mentor'&&((pause==='card'&&card)||(pause==='search'&&search)||
    (pause==='message'&&input.text==='模拟普通消息')||pause==='opening')){
    if(params.has('editedchoice'))(state.opened??={})[input.requestId]=turnId;
    state.pausedOnce=true;state.held=input;
    state.active={kind:'mentor',turnId,state:'paused',pauseReason:'waiting_credits',
      coachPause:{...(params.has('reconfirmed')?{revision:{reviewVersion:0,upstream:{about:2}}}:{}),stepId:input.stepId,requestId:input.requestId,version:input.coach.version,notes:!params.has('emptyreply'),preview:params.has('emptyreply')?'':'已经写好的回复。'}};save();
    if(params.has('lostopen')&&!state.savedClose)throw Error('opened event lost');
    return stream({type:'opened',turnId},...(params.has('emptyreply')?[]:[{type:'text',delta:'已经写好的回复。'},{type:'step',id:'notes'}]),
      {type:'error',code:'TURN_PAUSED_FOR_CREDITS',turnId});
  }
  const refusal=params.get('refuse');
  if(refusal&&!state.rejected&&(params.has('opening')||card||search||input.text==='模拟普通消息')){
    state.rejected=true;save();
    return new Response('data: '+JSON.stringify({type:'error',code:refusal})+'\n\n');
  }
  if(search&&!state.rejected&&(params.has('searchlimit')||params.has('searchunknown'))){
    state.rejected=true;save();
    return new Response(JSON.stringify({error:'TURN_RATE_LIMIT'}),{status:params.has('searchlimit')?429:503});
  }
  const message=input.text==='模拟普通消息';
  if(!state.rejected&&((card&&(params.has('cardlimit')||params.has('cardunknown')))||(message&&params.has('messageunknown')))){
    state.rejected=true;save();
    return new Response(JSON.stringify({error:'TURN_RATE_LIMIT'}),{status:params.has('cardlimit')?429:503});
  }
  const opened=state.opened??={};
  const previous=opened[input.requestId];
  if(previous&&params.has('replaybusy')&&!state.busyOnce){
    state.busyOnce=true;
    state.active={turnId,state:'running'};
  }
  const failCount=params.has('cardthree')?3:params.has('cardtwice')?2:params.has('cardfail')?1:0;
  const outcome=params.get('settle');
  const settle=outcome&&!state.settledOnce&&(card||search||message||params.has('opening'))&&!previous;
  const code=params.get('openedError')||'TURN_CALL_UNKNOWN';
  const openedError=params.get('openedError')&&!state.failures&&(card||search||message)&&!previous;
  const failed=(settle?outcome!=='success'&&outcome!=='cut':!!openedError)
    ||(search&&params.has('searchfail')&&!state.failures)||(params.has('openfail')&&!state.failures)||(card&&(state.failures||0)<failCount);
  if(input.kind==='mentor'&&!previous){
    opened[input.requestId]=turnId;
    state.last={turnId,settlement:'done',failureCode:failed?(openedError?code.toLowerCase():'TURN_FAILED'):null};
    if(settle){
      state.checks=0;state.settledOnce=true;
      Object.assign(state.last,{settlement:'pending',closeKind:failed?'interrupted':'completed',failureCode:failed?code.toLowerCase():null});
    }
    if(outcome==='uncertain'&&settle)state.last=null;
    if(outcome==='active'&&settle){state.last=null;state.active={turnId,state:'running'};}
    if(failed)state.failures=(state.failures||0)+1;
  }
  if(input.kind==='mentor' && (previous||failed)){
    save();
    return new Response([{type:'opened',replay:!!previous,turnId:previous||turnId},{type:'error',code:previous?'TURN_REQUEST_REPLAYED':settle||openedError?code:'TURN_FAILED',turnId:previous||turnId}]
      .map(event=>'data: '+JSON.stringify(event)+'\n\n').join(''));
  }
  if(input.kind==='mentor'){
    const i=stepIds.indexOf(input.stepId);
    if(i!==state.count)throw Error('wrong step');
    state.filled=Math.max(state.filled,i+1);
    if(i>0&&input.text==='补足对标')state.qualified=3;
    if(i>0&&input.text.includes('两小时'))state.correction=true;
    if(params.has('repeat')&&!state.cycle&&(input.text==='我选择继续找对标账号'||input.text.startsWith('我确认了这些关键词'))){
      state.cycle=1;state.choice=null;state.keyword=false;
    }
    if(input.text==='继续搜索对标账号')state.qualified=params.has('short')?1:3;
    const content=JSON.stringify({format:'agent-turn.v1',roundId,stepId:input.stepId,message:resuming?'已经写好的回复。':['先核对店铺信息。','请核对平台和对标来源。','先试一条取货视频。'][i],card:null});
    const pair={turnId,requestId:input.requestId,rootRequestId:input.rootRequestId};
    state.messages.push({...pair,role:'user',content:input.text,seq:turnId*2-1},{...pair,role:'assistant',content,seq:turnId*2});
  }else{
    if(input.acceptedCredits!==350||input.coach.draftId!==draftId||input.coach.version!==draft().snapshot.steps.strategy.version||state.count!==3)throw Error('bad report');
    if(params.has('refused')&&turnId===1){save();return new Response(JSON.stringify({code:'TURN_CONFIGURATION'}),{status:503})}
    if(params.has('slow'))state.finishAt=Date.now()+37000;
    state.report={requestId:input.requestId,turnId,state:'closed',delivered:true,settlement:'done',fixedCredits:350,chargedCredits:350,body};
    if(outcome&&!state.settledOnce){
      state.settledOnce=true;
      const delivered=outcome==='success';
      Object.assign(state.report,{settlement:'pending',closeKind:delivered?'completed':'interrupted',delivered,
        chargedCredits:params.has('refunded')?0:null,body:delivered?body:null});
      state.last={turnId,closeKind:state.report.closeKind,settlement:'pending',failureCode:delivered?null:'turn_call_unknown'};
      state.checks=0;
    }
    if(params.has('unresolved')){state.report=null;save();throw Error('unknown')}
    if(params.has('restricted'))Object.assign(state.report,{restricted:true,body:null,diagnosis:{statement:'仅诊断',verdict:'建议尝试',platform:'YouTube',reasons:['适合本地'],sample:'样例'}});
  }
  save();
  if(settle&&outcome==='cut'){
    state.last.failureCode='turn_reply_cut';save();
    return new Response([{type:'opened',turnId},{type:'error',code:'TURN_REPLY_CUT',turnId}]
      .map(event=>'data: '+JSON.stringify(event)+'\n\n').join(''));
  }
  if(resuming&&params.has('resumelost'))throw Error('lost resume response');
  if(card&&params.has('cardlost'))throw Error('lost response');
  if(params.has('lost')&&input.kind==='report')throw Error('lost response');
  return new Response([{type:'opened',turnId},{type:'result',turnId,kindResult:{result:'applied'}}].map(event=>'data: '+JSON.stringify(event)+'\n\n').join(''));
  });
};
if(params.has('ready'))save();
const readCounts={cards:0,shortfall:0};
const client=trpc.createClient({links:[httpLink({url:'/trpc',fetch:async(url,init)=>{
  const u=new URL(url,location.href);
  if(params.has('keywords')&&u.pathname.endsWith('.shortfall'))await new Promise(r=>setTimeout(r,300));
  const path=u.pathname.split('.').pop();
  if(params.has('rejectchoice')&&['confirmCard','chooseShortfall'].includes(path))throw Error('confirmation rejected');
  if(['cards','shortfall'].includes(path)&&(params.get('read')===path||params.get('read')==='both')
    &&(params.has('initial')||(path==='cards'?state.keyword:state.choice))){
    if(params.has('slow'))await new Promise(r=>setTimeout(r,1800));
    const count=++readCounts[path];
    sessionStorage.setItem('reads:'+path,String(count));
    const skip=params.has('background')?1:0;
    if(skip&&count===1)setTimeout(()=>queryClient.invalidateQueries({queryKey:[['research',path]]}),900);
    if(count>skip&&count<=skip+Number(params.get('fail')))throw Error('research read unavailable');
  }
  if(params.has('layoutlag')&&['benchmarks','cards'].includes(path))await new Promise(r=>setTimeout(r,620));
  if(path==='read'&&state.finalized&&params.has('lag'))await new Promise(r=>setTimeout(r,250));
  const result=await transaction(()=>api(path,JSON.parse(init.body||u.searchParams.get('input')||'null')));
  if(path==='information'&&params.has('notelag'))await new Promise(r=>setTimeout(r,1500));
  if(path==='information'&&params.has('notelost'))throw Error('lost response');
  if(params.has('finallost')&&['positionPublish','reportFinalize'].includes(path))throw Error('lost response');
  return json({result:{data:result}});
}})]});
const queryClient=new QueryClient();
function Goals(){
  const summary=trpc.growth.summary.useQuery({businessId});
  const brand={id:businessId,name:'周末蛋糕店',asOf:facts.today,works:[],
    platforms:[{platform:'youtube',name:'周末蛋糕店',handle:null,fans:null,weekNewFans:null,readOn:null}]};
  return summary.data?h(GoalCanvas,{facts:summary.data,view:{brand,platform:'all',canSwitch:false},slotId:null,onPick:()=>{},open:()=>{}}):null;
}
// The isolated preview never leaves the fixture to make a payment.
document.addEventListener('click',event=>{
  const link=event.target.closest('a');
  if(link?.getAttribute('href')!=='/app/profile?tab=subscription')return;
  event.preventDefault();
  transaction(()=>{state.funded=true;save();link.textContent='模拟充值已到账';window.dispatchEvent(new Event('focus'))});
});
function App(){
  const reads=useAccountReads(true);
  return h(AccountReads.Provider,{value:reads},h(PositionEdits,null,
    h('div',{className:workspace.frame},h('div',{className:workspace.body},h('div',{className:workspace.center},
    h('main',{className:workspace.pane,'data-workspace-pane':''},
      h('p',null,'本机模拟 · 虚构对话、对标和积分，不连接外部服务'),
      h('button',{onClick:()=>{for(const key of Object.keys(sessionStorage))if(key==='fixture'||key.startsWith('coach:')||key.startsWith('coach-report:'))sessionStorage.removeItem(key);location.replace('/')}},'新建模拟案例'),
      params.has('empty')&&h('button',{onClick:()=>transaction(()=>{state.funded=true;save();window.dispatchEvent(new Event('focus'))})},'模拟充值到账'),
      params.get('tab')==='goals'?h(Goals):h(PositionStart)))))));
}
createRoot(document.getElementById('root')).render(h(trpc.Provider,{client,queryClient},h(QueryClientProvider,{client:queryClient},h(GoalTargetProvider,null,h(App)))));
`;

let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage('',entry);
  if (process.env.COACH_SHOTS) writeFileSync(process.env.COACH_SHOTS+'/index.html',html);
  browser = await chromium.launch({headless:true});
},90000);
afterAll(async()=>browser?.close());
const button=(page:Page,name:RegExp)=>page.getByRole('button',{name});
const state=(page:Page)=>page.evaluate(()=>JSON.parse(sessionStorage.fixture));
const shot=async(page:Page,name:string)=>{
  if(process.env.COACH_SHOTS)await page.screenshot({path:process.env.COACH_SHOTS+'/'+name+'.png',fullPage:true});
};
async function start(width:number,mode=''){
  const tab=await openTab(browser,html,{width,height:850,touch:width<600});
  tab.page.setDefaultTimeout(7000);
  tab.page.on('pageerror',e=>console.error(e.message));
  await tab.page.goto('http://127.0.0.1:17643/'+mode);
  return tab;
}
for(const width of [1280,390]) it('continues three verified steps, asks before a report and enters the matching goals at '+width,async()=>{
  const {page:p,errors,close}=await start(width,width===390?'?lost':'');
  try{
    const click=async(name:RegExp)=>button(p,name).click();
    await click(/建立访谈草稿/);
    await click(/开始对话/);
    await click(/核对无误/);
    await click(/开始诊断与对标/);
    await ui(button(p,/继续搜索对标账号/)).toBeEnabled();
    await ui(button(p,/核对无误/)).toHaveCount(0);
    await p.reload();
    await ui(button(p,/继续搜索对标账号/)).toBeEnabled();
    expect((await state(p)).posts).toHaveLength(2);
    await click(/继续搜索对标账号/);
    await ui(p.getByText(/已核实 3 个/)).toBeVisible();
    expect(await p.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await ui(p.getByText('已分析 26 条作品')).toBeVisible();
    await p.getByRole('link',{name:'[3]'}).first().click();
    await ui(p.locator('li:target')).toContainText('模拟烘焙店3');
    await shot(p,'diagnosis-'+width);
    await click(/核对无误/);
    await click(/讨论定位与执行方案/);
    await ui(button(p,/核对无误/)).toBeEnabled();
    await shot(p,'strategy-'+width);
    await click(/核对无误/);
    await click(/生成完整报告/);
    await click(/^取消$/);
    expect((await state(p)).confirms).toEqual(['about','diagnosis','strategy']);
    expect((await state(p)).posts).toHaveLength(4);
    await click(/生成完整报告/);
    await button(p,/确认生成/).evaluate((el:HTMLButtonElement)=>{el.click();el.click()});
    await ui(p.getByText('30 秒看懂',{exact:true})).toBeVisible();
    await p.reload();
    await ui(button(p,/^定稿$/)).toBeVisible();
    await shot(p,'report-'+width);
    await click(/全部展开/);
    await click(/^了解你/);
    await ui(button(p,/^定稿$/)).toHaveCount(0);
    await click(/返回当前步骤/);
    await click(/^定稿$/);
    await click(/再看看/);
    expect((await state(p)).finals).toBe(0);
    await click(/^定稿$/);
    await shot(p,'finalize-'+width);
    await click(/确定定稿/);
    await p.waitForURL(/business=.*002&tab=goals/);
    await ui(p.getByText('目标和计划',{exact:true})).toBeVisible();
    await ui(button(p,/查看首月目标和计划/)).toHaveCount(0);
    await ui(button(p,/确认目标，预览计划/)).toBeVisible();
    await shot(p,'goal-'+width);
    await click(/确认目标，预览计划/);
    await ui(button(p,/就按这个来/)).toBeEnabled();
    expect((await state(p)).facts.slots).toEqual([]);
    await shot(p,'plan-'+width);
    await click(/就按这个来/);
    await ui(button(p,/^去定选题$/)).toBeVisible();
    const result=await state(p);
    expect(result.facts.slots).toHaveLength(12);
    const count=p.getByText('0 / 12',{exact:true}).first();
    await ui(count).toBeVisible();
    expect(await count.evaluate(e=>e.getBoundingClientRect().right)).toBeLessThanOrEqual(width);
    expect(await p.evaluate(()=>{const pane=document.querySelector('main[data-workspace-pane]')!;return pane.scrollWidth-pane.clientWidth})).toBe(0);
    expect(await p.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await shot(p,'adopted-'+width);
    expect(result.finals).toBe(1);
    expect(result.posts.filter((p:{kind:string})=>p.kind==='report')).toHaveLength(1);
    expect(errors).toEqual([]);
  }catch(error){console.error((await p.locator('body').innerText()).slice(0,900));throw error}
  finally{await close()}
},45000);

it('shows only the authorized diagnosis on a limited report',async()=>{
  const {page,close}=await start(390,'?report&restricted');
  try{
    await button(page,/生成完整报告/).click();
    await button(page,/确认生成/).click();
    await ui(page.getByText(/仅诊断/)).toBeVisible();
    await ui(button(page,/^定稿$/)).toHaveCount(0);
    await ui(page.getByText(/周末给本地家长/)).toHaveCount(0);
  }finally{await close()}
});

it('requires an explicit shortfall decision and never auto-sends a paid continuation',async()=>{
  const {page:p,close}=await start(390,'?second&short');
  try{
    await button(p,/开始诊断与对标/).click();
    await button(p,/继续搜索对标账号/).click();
    await p.getByRole('radio',{name:/用现有 1 个/}).check();
    await ui(button(p,/核对无误/)).toHaveCount(0);
    await button(p,/确认选择/).click();
    await ui(button(p,/核对无误/)).toBeEnabled();
    await p.reload();
    await ui(button(p,/核对无误/)).toBeEnabled();
    expect((await state(p)).posts).toHaveLength(2);
    await button(p,/核对无误/).click();
    await button(p,/讨论定位与执行方案/).click();
    await button(p,/核对无误/).click();
    await ui(p.getByText(/对标样本不足，结论仅供参考/)).toBeVisible();
  }finally{await close()}
},25000);

it('keeps an unanswered report request blocked on reload and manual result checks',async()=>{
  const {page:p,close}=await start(1280,'?report&unresolved');
  try{
    await button(p,/生成完整报告/).click();
    await button(p,/确认生成/).click();
    await ui(button(p,/只查报告结果/)).toBeVisible();
    await p.reload();
    await button(p,/只查报告结果/).click();
    await ui(button(p,/生成完整报告/)).toHaveCount(0);
    expect((await state(p)).posts).toHaveLength(1);
  }finally{await close()}
});

it('recovers a confirmed keyword after reload and waits for consent before sending',async()=>{
  const {page:p,close}=await start(1280,'?second&keywords');
  try{
    await button(p,/开始诊断与对标/).click();
    await ui(p.getByRole('link',{name:/还要核对对标来源/})).toBeVisible();
    await button(p,/确认关键词/).click();
    await ui(button(p,/将选择发给教练/)).toBeVisible();
    await p.reload();
    await button(p,/将选择发给教练/).click();
    await ui(p.getByRole('log').getByText(/确认了这些关键词/)).toBeVisible();
    const result=await state(p);
    expect(result.posts).toHaveLength(2);
    expect(result.posts[1].text).toContain('生日蛋糕');
    await button(p,/继续搜索对标账号/).click();
    await button(p,/核对无误/).click();
    await ui(button(p,/讨论定位与执行方案/)).toBeVisible();
    await ui(button(p,/将选择发给教练/)).toHaveCount(0);
    await button(p,/讨论定位与执行方案/).click();
    await ui(button(p,/核对无误/)).toBeEnabled();
    await ui(button(p,/将选择发给教练/)).toHaveCount(0);
  }finally{await close()}
},25000);

it('does not hand an unrelated current version to the goal page',async()=>{
  const {page:p,close}=await start(1280,'?report&changed&lag');
  try{
    await button(p,/生成完整报告/).click();
    await button(p,/确认生成/).click();
    await button(p,/^定稿$/).click();
    await button(p,/确定定稿/).click();
    await ui(p.getByText(/暂时无法确认目标页使用的定位版本/)).toBeVisible();
    await p.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await p.evaluate(()=>document.dispatchEvent(new Event('visibilitychange',{bubbles:true})));
    await p.reload();
    await button(p,/核对定稿并进入目标页/).click();
    await ui(p.getByText(/暂时无法确认目标页使用的定位版本/)).toBeVisible();
    expect(p.url()).not.toContain('tab=goals');
    expect((await state(p)).finals).toBe(1);
  }finally{await close()}
});

it('retains edits and asks before invalidating earlier confirmations',async()=>{
  const {page:p,close}=await start(390,'?second');
  try{
    await button(p,/开始诊断与对标/).click();
    await button(p,/^修改$/).first().click();
    await p.getByLabel('诊断',{exact:true}).fill('先核对可用时间');
    await button(p,/保存笔记/).click();
    await ui(p.getByText('先核对可用时间')).toBeVisible();
    await p.reload();
    await ui(p.getByText('先核对可用时间')).toBeVisible();
    const send=async(text:string)=>{
      await p.getByLabel('给教练的回复').fill(text);
      await button(p,/^发送 ·/).click();
    };
    await send('继续');
    await ui(p.getByText(/请核对对标来源和笔记/).first()).toBeVisible();
    await send('每周只有两小时');
    await ui(p.getByText(/原文 · 每周三小时/)).toBeVisible();
    await button(p,/^了解你/).click();
    await ui(p.getByText(/待核对的新建议「每周两小时」/)).toBeVisible();
    await button(p,/返回当前步骤/).click();
    await button(p,/保留原文/).click();
    await ui(button(p,/保留原文/)).toHaveCount(0);
    expect((await state(p)).count).toBe(1);
    await send('现在每周两小时');
    await p.reload();
    await button(p,/采用更正/).click();
    await ui(p.getByText('每周两小时',{exact:true})).toBeVisible();
    expect((await state(p)).count).toBe(0);
    await button(p,/核对无误/).click();
    await ui(p.getByText('先核对可用时间')).toBeVisible();
    await button(p,/继续搜索对标账号/).click();
    await button(p,/核对无误/).click();
    await ui(button(p,/讨论定位与执行方案/)).toBeVisible();
  }finally{await close()}
},30000);

it('retries a pre-open refusal with the same request only on confirmation, edits and saves',async()=>{
  const {page:p,close}=await start(390,'?report&refused');
  try{
    await button(p,/生成完整报告/).click();
    await button(p,/确认生成/).click();
    await ui(button(p,/只查报告结果/)).toBeVisible();
    await p.reload();
    await button(p,/重试同一请求/).click();
    expect((await state(p)).posts).toHaveLength(1);
    await button(p,/确认生成/).click();
    await button(p,/修改报告/).click();
    const editor=p.getByLabel('报告正文');
    await ui(editor).toBeVisible();
    await editor.fill((await editor.inputValue()).replace('本周拍摄','下周拍摄'));
    await button(p,/保存修改/).click();
    await ui(editor).toHaveCount(0);
    await p.reload();
    await p.getByText('目录与完整报告').click();
    await ui(p.getByText(/下周拍摄一次/)).toBeVisible();
    const {posts}=await state(p);
    expect(posts).toHaveLength(2);
    expect(posts[1].requestId).toBe(posts[0].requestId);
    await button(p,/^定稿$/).click();
    await button(p,/确定定稿/).click();
    await p.waitForURL(/tab=goals/);
  }finally{await close()}
},25000);

it('retains finalization when a running report outlasts interview polling',async()=>{
  const {page:p,close}=await start(1280,'?report&slow');
  try{
    await p.clock.install();
    await button(p,/生成完整报告/).click();
    await button(p,/确认生成/).click();
    await ui(p.getByText(/报告生成中/)).toBeVisible();
    await p.reload();
    await ui(p.getByText(/报告生成中/)).toBeVisible();
    await p.clock.runFor(41000);
    await ui(button(p,/^定稿$/)).toBeEnabled();
    expect((await state(p)).posts).toHaveLength(1);
  }finally{await close()}
},25000);

it('requires a brand impact preview before publishing the selected report',async()=>{
  const {page:p,close}=await start(390,'?report&brand&lag');
  try{
    await button(p,/生成完整报告/).click();
    await button(p,/确认生成/).click();
    await button(p,/核对换版影响并定稿/).click();
    await button(p,/查看定稿对各平台的影响/).click();
    await ui(p.getByText(/品牌将新增一版定位/)).toBeVisible();
    expect((await state(p)).finals).toBe(0);
    await button(p,/确认采用/).click();
    await p.waitForURL(/business=.*002&tab=goals/);
    expect((await state(p)).finals).toBe(1);
  }finally{await close()}
},20000);

for(const kind of ['keywords','short']) it('sends identical choices once per confirmation: '+kind,async()=>{
  const {page:p,close}=await start(390,'?second&repeat&'+kind);
  try{
    await button(p,/开始诊断与对标/).click();
    if(kind==='short')await button(p,/继续搜索对标账号/).click();
    for(let i=0;i<2;i++){
      await button(p,kind==='short'?/确认选择/:/确认关键词/).click();
      await ui(button(p,/将选择发给教练/)).toBeEnabled();
      await p.reload();
      await button(p,/将选择发给教练/).click();
      await ui(p.getByRole('log').getByText(/我确认了这些关键词|我选择继续找对标账号/)).toHaveCount(i+1);
      await ui(button(p,/将选择发给教练/)).toHaveCount(0);
      await p.reload();
    }
    const {posts}=await state(p);
    expect(posts.at(-1).text).toBe(posts.at(-2).text);
    expect(posts.at(-1).requestId).not.toBe(posts.at(-2).requestId);
    await ui(button(p,/将选择发给教练/)).toHaveCount(0);
  }finally{await close()}
},20000);

for(const target of ['finalfail','finallost','finallost&brand','finallost&lag&switch','finallost&lag&brand&switch']) it('rechecks finalization on reconnect: '+target,async()=>{
  const {page:p,close}=await start(390,'?report&'+target);
  try{
    await button(p,/生成完整报告/).click();
    await button(p,/确认生成/).click();
    if(target.includes('brand')){
      await button(p,/核对换版影响并定稿/).click();
      await button(p,/查看定稿对各平台的影响/).click();
      await button(p,/确认采用/).click();
      await ui(button(p,/核对保存结果/)).toBeVisible();
    }else{
      await button(p,/^定稿$/).click();
      await button(p,/确定定稿/).click();
      await ui(p.getByText(/结果还没有确认/)).toBeVisible();
    }
    if(target.includes('switch')){
      await p.evaluate(()=>{
        for(const value of ['hidden','visible']){
          Object.defineProperty(document,'visibilityState',{value,configurable:true});
          document.dispatchEvent(new Event('visibilitychange',{bubbles:true}));
        }
        window.dispatchEvent(new Event('focus'));
      });
    }else{
      await p.context().setOffline(true);
      await p.waitForFunction(()=>!navigator.onLine);
      await p.context().setOffline(false);
      await p.waitForFunction(()=>navigator.onLine);
    }
    if(target==='finalfail'){
      await ui(button(p,/^定稿$/)).toBeEnabled();
      expect((await state(p)).finals).toBe(0);
    }else{
      await p.waitForURL(/business=.*002&tab=goals/);
      expect((await state(p)).finals).toBe(1);
    }
  }finally{await close()}
},20000);

for(const failure of ['cardfail','cardlimit','openfail']) it('permits explicit new input after a confirmed failure: '+failure,async()=>{
  const {page:p,close}=await start(390,'?second&keywords&'+failure);
  try{
    await button(p,/开始诊断与对标/).click();
    const reply=p.getByLabel('给教练的回复');
    if(failure==='openfail'){
      await ui(reply).toBeEnabled();
      await ui(p.getByText(/已保留输入|请先核对对话/)).toHaveCount(0);
      await ui(p.getByText(/点击下方按钮开始/)).toHaveCount(0);
      await p.reload();
      await ui(p.getByText(/开场未完成/)).toBeVisible();
      await ui(p.getByText(/点击下方按钮开始/)).toHaveCount(0);
      await reply.fill('请帮我找本地同行');
      await button(p,/^发送 ·/).click();
    }else{
      await button(p,/确认关键词/).click();
      const send=button(p,/将选择发给教练/);
      await send.click();
      await ui(send).toBeEnabled();
      await ui(reply).toHaveValue('');
      await ui(p.getByText(/已保留输入|请先核对对话/)).toHaveCount(0);
      await ui(button(p,/^发送 ·/)).toBeDisabled();
      await p.reload();
      await ui(send).toBeEnabled();
      await send.click();
    }
    await ui(p.getByRole('log').getByText(/请帮我找本地同行|我确认了这些关键词/)).toBeVisible();
    await ui(reply).toHaveValue('');
    await p.reload();
    await ui(reply).toBeEnabled();
    await ui(button(p,/将选择发给教练/)).toHaveCount(0);
    const {posts}=await state(p);
    expect(posts).toHaveLength(failure==='openfail'?2:3);
    expect(posts.at(-1).requestId===posts.at(-2).requestId).toBe(failure==='cardlimit');
  }finally{await close()}
},25000);

it('recognizes a saved note on reload before its acknowledgment arrives',async()=>{
  const {page:p,close}=await start(390,'?notelag');
  try{
    await button(p,/建立访谈草稿/).click();
    await button(p,/开始对话/).click();
    await button(p,/^修改$/).first().click();
    await p.getByRole('textbox',{name:'目标',exact:true}).fill('周末多三份订单');
    await button(p,/^保存笔记$/).click();
    await p.waitForFunction(()=>JSON.parse(sessionStorage.fixture).edits[0]===1);
    await p.reload();
    await ui(p.getByText('周末多三份订单',{exact:true})).toBeVisible();
    await ui(button(p,/核对无误/)).toBeEnabled();
    await ui(button(p,/取消修改/)).toHaveCount(0);
    expect((await state(p)).edits[0]).toBe(1);
  }finally{await close()}
},20000);

for(const failure of ['cardlimit','cardfail']) it('preserves the draft on choice failure: '+failure,async()=>{
  const {page:p,close}=await start(390,'?second&keywords&'+failure);
  try{
    await button(p,/开始诊断与对标/).click();
    await button(p,/确认关键词/).click();
    const reply=p.getByLabel('给教练的回复');
    const send=button(p,/将选择发给教练/);
    await reply.fill('还有一个草稿');
    await send.click();
    await ui(send).toBeEnabled();
    await ui(reply).toHaveValue('还有一个草稿');
    await send.click();
    await ui(send).toHaveCount(0);
    await ui(reply).toHaveValue('还有一个草稿');
    expect((await state(p)).posts.at(-1).text).not.toContain('草稿');
  }finally{await close()}
},20000);

for(const failure of ['cardlimit','cardfail']) it('recognizes the successful retry from server history alone: '+failure,async()=>{
  const {page:p,close}=await start(1280,'?second&keywords&'+failure);
  try{
    await button(p,/开始诊断与对标/).click();
    await button(p,/确认关键词/).click();
    const send=button(p,/将选择发给教练/);
    await send.click();
    await ui(send).toBeEnabled();
    await send.click();
    await ui(p.getByRole('log').getByText(/我确认了这些关键词/)).toBeVisible();
    const saved=await state(p);
    // A separate browser context gets only the synthetic server snapshot.
    const tab=await openTab(browser,html,{width:1280,height:850});
    try{
      await tab.page.addInitScript(f=>{sessionStorage.fixture=JSON.stringify(f)},saved);
      await tab.page.goto(p.url());
      await ui(tab.page.getByRole('log').getByText(/我确认了这些关键词/)).toBeVisible();
      await ui(button(tab.page,/将选择发给教练/)).toHaveCount(0);
      expect((await state(tab.page)).posts).toHaveLength(3);
    }finally{await tab.close()}
  }finally{await close()}
},20000);

it('only queries until the user explicitly retries an unknown choice',async()=>{
  const {page:p,close}=await start(390,'?second&keywords&cardunknown');
  try{
    await button(p,/开始诊断与对标/).click();
    await button(p,/确认关键词/).click();
    await button(p,/将选择发给教练/).click();
    await ui(button(p,/只查结果/)).toBeEnabled();
    await p.reload();
    await button(p,/只查结果/).click();
    await ui(button(p,/只查结果/)).toBeEnabled();
    await ui(button(p,/重试同一请求/)).toBeEnabled();
    await ui(button(p,/将选择发给教练/)).toBeDisabled();
    expect((await state(p)).posts).toHaveLength(2);
    await ui(p.getByText(/不会重复扣费/)).toBeVisible();
    await ui(button(p,/用原选择重试同一请求/)).toBeEnabled();
    // The one-time scroll after reload can run between separate boundingBox calls.
    const boxes=await retry(p).or(button(p,/只查结果/)).evaluateAll(buttons=>buttons.map(button=>{
      const {x,y,width,height}=button.getBoundingClientRect();
      return {label:button.textContent,x,y,width,height};
    }));
    expect(boxes).toHaveLength(2);
    const [payBox,checkBox]=boxes;
    expect(payBox.label).toContain('重试同一请求');
    expect(checkBox.label).toBe('只查结果');
    expect(boxes.every(box=>box.width>0 && box.height>0)).toBe(true);
    expect(checkBox.y>=payBox.y+payBox.height || checkBox.x>payBox.x+payBox.width).toBe(true);
    await button(p,/重试同一请求/).click();
    await sentOnce(p,'');
    const {posts}=await state(p);
    expect(posts).toHaveLength(3);
    expect(posts[2].requestId).toBe(posts[1].requestId);
  }finally{await close()}
},20000);

it('acknowledges a recovered note after a lost response',async()=>{
  const {page:p,close}=await start(390,'?notelost');
  try{
    await button(p,/建立访谈草稿/).click();
    await button(p,/开始对话/).click();
    await button(p,/^修改$/).first().click();
    await p.getByRole('textbox',{name:'目标',exact:true}).fill('周末多三份订单');
    await button(p,/^保存笔记$/).click();
    await ui(button(p,/核对无误/)).toBeEnabled();
    await ui(p.getByText(/修改已保存/).first()).toBeVisible();
    await ui(p.getByText(/未能核对操作结果/)).toHaveCount(0);
    expect((await state(p)).edits[0]).toBe(1);
  }finally{await close()}
},20000);

const pay=(p:Page)=>button(p,/将选择发给教练/);
const retry=(p:Page)=>button(p,/重试同一请求/);
const reply=(p:Page)=>p.getByLabel('给教练的回复');
const draftText='保留我的草稿';
const choiceText=/我确认了这些关键词|我选择继续找对标账号|我选择先用现有的/;
async function choose(p:Page,kind:string){
  await button(p,/开始诊断与对标/).click();
  if(kind!=='keywords'){
    await button(p,/继续搜索对标账号/).click();
    if(kind==='generate')await p.getByRole('radio',{name:/用现有 1 个/}).check();
  }
  await button(p,kind==='keywords'?/确认关键词/:/确认选择/).click();
  await reply(p).fill(draftText);
  await ui(pay(p)).toBeEnabled();
}
async function sentOnce(p:Page,words=draftText){
  await ui(p.getByRole('log').getByText(choiceText)).toHaveCount(1);
  await ui(pay(p)).toHaveCount(0);
  await ui(retry(p)).toHaveCount(0);
  await ui(reply(p)).toHaveValue(words);
  if(words)await ui(button(p,/^发送 ·/)).toBeEnabled();
  else await ui(button(p,/^发送 ·/)).toBeDisabled();
}
async function newTab(p:Page){
  const q=await p.context().newPage();
  q.setDefaultTimeout(7000);
  await q.route('**/*',r=>r.request().isNavigationRequest()?r.fulfill({contentType:'text/html',body:html}):r.fulfill({status:204}));
  await q.goto(p.url());
  return q;
}
async function another(p:Page){
  const q=await newTab(p);
  await ui(reply(q)).toHaveValue('');
  await reply(q).fill('另一个窗口');
  return q;
}
for(const kind of ['keywords','short']) {
  it('recovers an offline choice with its original id: '+kind,async()=>{
    const {page:p,close}=await start(390,'?second&'+kind);
    try{
      await choose(p,kind);
      const before=(await state(p)).posts.length;
      await p.context().setOffline(true);
      await p.waitForFunction(()=>!navigator.onLine);
      await pay(p).click();
      await ui(button(p,/只查结果/)).toBeEnabled();
      await ui(retry(p)).toHaveCount(0);
      const pending=await p.evaluate(()=>JSON.parse(sessionStorage[Object.keys(sessionStorage).find(k=>k.endsWith(':pending'))!]));
      await p.context().setOffline(false);
      await ui(retry(p)).toBeEnabled();
      await p.reload();
      await ui(retry(p)).toBeEnabled();
      expect((await state(p)).posts).toHaveLength(before);
      await retry(p).dblclick();
      await sentOnce(p);
      expect((await state(p)).posts.at(-1).requestId).toBe(pending.requestId);
      expect((await state(p)).posts).toHaveLength(before+1);
    }finally{await close()}
  },20000);
  it('recognizes a choice saved before a lost response: '+kind,async()=>{
    const {page:p,close}=await start(390,'?second&'+kind+'&cardlost');
    try{
      await choose(p,kind);
      const before=(await state(p)).posts.length;
      await pay(p).click();
      await sentOnce(p);
      await p.reload();
      await sentOnce(p);
      expect((await state(p)).posts).toHaveLength(before+1);
    }finally{await close()}
  },20000);
  it('recovers earlier failed ids in a fresh tab: '+kind,async()=>{
    const twice=kind==='keywords';
    const {page:p,close}=await start(1280,'?second&shared=b&'+kind+(twice?'&cardtwice':'&cardfail'));
    try{
      await choose(p,kind);
      await pay(p).click();
      await ui(pay(p)).toBeEnabled();
      if(twice)await pay(p).click();
      else{
        await reply(p).fill('先聊其他问题');
        await button(p,/^发送 ·/).click();
        await ui(p.getByRole('log').getByText('先聊其他问题')).toBeVisible();
        await reply(p).fill(draftText);
      }
      await ui(pay(p)).toBeEnabled();
      const q=await another(p);
      // Both tabs get a single click, even if the new tab has to reconcile historical failures.
      await ui(pay(q)).toBeEnabled();
      await ui(reply(q)).toHaveValue('另一个窗口');
      await Promise.all([pay(p).click(),pay(q).click()]);
      await sentOnce(p);
      await sentOnce(q,'另一个窗口');
      await p.reload();
      await q.reload();
      await sentOnce(p);
      await sentOnce(q,'另一个窗口');
      const saved=await p.evaluate(()=>JSON.parse(localStorage['coach-test:b']));
      const attempts=saved.posts.filter((x:{text:string})=>choiceText.test(x.text));
      // A concurrent success may stop reconciliation after the very first replay.
      expect(attempts.filter((item:{requestId:string})=>item.requestId===attempts[0].requestId)).toHaveLength(2);
      expect(new Set(attempts.map((x:{requestId:string})=>x.requestId)).size).toBe(twice?3:2);
      expect(saved.messages.filter((m:{content:string})=>choiceText.test(m.content))).toHaveLength(1);
    }finally{await close()}
  },25000);
}
it('rechecks a 503 retry after the other tab succeeded without sending again',async()=>{
  const {page:p,close}=await start(1280,'?second&short&shared=a&cardunknown');
  try{
    await choose(p,'short');
    await pay(p).click();
    await ui(retry(p)).toBeEnabled();
    const q=await another(p);
    await pay(q).click();
    await sentOnce(q,'另一个窗口');
    await retry(p).click();
    await sentOnce(p);
    const saved=await p.evaluate(()=>JSON.parse(localStorage['coach-test:a']));
    expect(saved.posts).toHaveLength(4);
    expect(saved.posts[3].requestId).toBe(saved.posts[2].requestId);
  }finally{await close()}
},20000);
it('retains the generate choice after failure and reload until sent',async()=>{
  const {page:p,close}=await start(390,'?second&short&cardfail');
  try{
    await choose(p,'generate');
    await pay(p).click();
    await ui(pay(p)).toBeEnabled();
    await p.reload();
    await ui(pay(p)).toBeEnabled();
    await pay(p).click();
    await sentOnce(p);
    await p.reload();
    await sentOnce(p);
    expect((await state(p)).posts).toHaveLength(4);
  }finally{await close()}
},20000);

const sendText=async(p:Page,line:string)=>{
  await reply(p).fill(line);
  await button(p,/^发送 ·/).click();
};
for(const transition of ['next','enough','nocard'])it('retires obsolete generate action: '+transition,async()=>{
  const {page:p,close}=await start(390,'?second&short&'+transition);
  try{
    await choose(p,'generate');
    if(transition==='next'){
      await button(p,/核对无误/).click();
      await ui(button(p,/讨论定位与执行方案/)).toBeVisible();
    }else{
      await sendText(p,'补足对标');
      await ui(p.getByText(/已核实 3 个/)).toBeVisible();
    }
    await ui(pay(p)).toHaveCount(0);
    await p.reload();
    await ui(button(p,/核对无误|讨论定位与执行方案/)).toBeVisible();
    await ui(pay(p)).toHaveCount(0);
    expect((await state(p)).posts.filter((post:{text:string})=>choiceText.test(post.text))).toHaveLength(0);
  }finally{await close()}
},20000);

for(const kind of ['keywords','short'])it('shows single retry at the card: '+kind,async()=>{
  const {page:p,close}=await start(390,'?second&'+kind+'&cardunknown');
  try{
    await choose(p,kind);
    await pay(p).evaluate(el=>el.scrollIntoView({block:'end'}));
    await pay(p).click();
    const card=p.locator('#coach-sources');
    await ui(card.getByText(/不会重复扣费/)).toBeVisible();
    await ui(card.getByRole('button',{name:/重试同一请求/})).toBeEnabled();
    await ui(card.getByRole('button',{name:/只查结果/})).toBeEnabled();
    await ui(retry(p)).toHaveCount(1);
    await ui(pay(p).locator('..').locator('#coach-choice')).toHaveCount(1);
    await ui(card.locator('#coach-choice')).toBeInViewport({ratio:1});
    await ui(button(p,/消耗积分/).and(p.locator(':enabled'))).toHaveCount(1);
    await retry(p).click();
    await sentOnce(p);
  }finally{await close()}
},20000);

for(const mode of ['next','back'])for(const type of ['card','message'])it('follows a remote step while pending: '+mode+type,async()=>{
  const {page:p,close}=await start(390,'?second&short&shared=change&'+type+'unknown');
  try{
    await choose(p,'generate');
    if(type==='card')await pay(p).click();
    else {await sendText(p,'模拟普通消息');await reply(p).fill(draftText)}
    await ui(retry(p)).toBeEnabled();
    const saved=()=>p.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.endsWith(':pending')||k.endsWith(':text'))
      .map(k=>sessionStorage[k]).filter(Boolean));
    const pending=await saved();
    expect(pending).toContain(draftText);
    expect(pending.some(s=>s.includes('requestId'))).toBe(true);
    const q=await another(p);
    if(mode==='next')await button(q,/核对无误/).click();
    else{
      await sendText(q,'每周只有两小时');
      await button(q,/采用更正/).click();
    }
    const target=mode==='next'?'3':'1';
    await ui(q.locator('[data-position-step]')).toHaveAttribute('data-position-step',target);
    const count=(await state(q)).posts.length;
    await button(p,/只查结果/).click();
    await ui(p.locator('[data-position-step]')).toHaveAttribute('data-position-step',target);
    expect(await saved()).toEqual(expect.arrayContaining(pending));
    if(mode==='back'){
      await button(p,/核对无误/).click();
      await ui(retry(p)).toBeEnabled();
      await ui(reply(p)).toHaveValue(draftText);
    }
    expect((await p.evaluate(()=>JSON.parse(localStorage['coach-test:change']))).posts).toHaveLength(count);
  }finally{await close()}
},25000);

it('skips three recorded failures in one click without retrying a new failure',async()=>{
  const {page:p,close}=await start(390,'?second&keywords&cardthree&shared=three');
  try{
    await choose(p,'keywords');
    for(let i=1;i<=3;i++){
      await pay(p).click();
      await ui(pay(p)).toBeEnabled();
      expect((await state(p)).failures).toBe(i);
    }
    const q=await another(p);
    await pay(q).click();
    await sentOnce(q,'另一个窗口');
    const saved=await state(q);
    expect(saved.posts.slice(1,4).map((x:{requestId:string})=>x.requestId)).toEqual(saved.posts.slice(4,7).map((x:{requestId:string})=>x.requestId));
    expect(Object.keys(saved.opened)).toHaveLength(5);
    await p.reload();
    await sentOnce(p);
  }finally{await close()}
},25000);

it('stops at an active turn while checking a replay until explicitly sent again',async()=>{
  const {page:p,close}=await start(390,'?second&keywords&cardfail&shared=busy&replaybusy');
  try{
    await choose(p,'keywords');
    await pay(p).click();
    await ui(pay(p)).toBeEnabled();
    const q=await another(p);
    await pay(q).click();
    await ui(button(q,/只查结果/)).toBeEnabled();
    await ui(retry(q)).toHaveCount(0);
    await ui(pay(q)).toBeDisabled();
    const before=await state(q);
    expect(before.posts).toHaveLength(3);
    expect(before.posts[2].requestId).toBe(before.posts[1].requestId);
    await q.evaluate(()=>{
      const key='coach-test:busy';
      localStorage[key]=JSON.stringify({...JSON.parse(localStorage[key]),active:null});
    });
    await button(q,/只查结果/).click();
    await ui(pay(q)).toBeEnabled();
    await ui(reply(q)).toHaveValue('另一个窗口');
    expect((await state(q)).posts).toHaveLength(3);
    await pay(q).click();
    await sentOnce(q,'另一个窗口');
    expect((await state(q)).posts).toHaveLength(4);
  }finally{await close()}
},25000);

it('never offers a pending keyword payment while loading a remotely confirmed step',async()=>{
  const {page:p,close}=await start(390,'?second&keywords&cardunknown&shared=advance');
  try{
    await choose(p,'keywords');
    await pay(p).click();
    await ui(retry(p)).toBeEnabled();
    const q=await another(p);
    await sendText(q,'补足对标');
    await ui(q.getByText(/已核实 3 个/)).toBeVisible();
    await button(q,/核对无误/).click();
    await ui(button(q,/讨论定位与执行方案/)).toBeVisible();
    await p.evaluate(()=>{
      new MutationObserver(()=>{
        if(document.querySelector('[data-position-step="3"]')&&
          Array.from(document.querySelectorAll('button:enabled')).some(b=>b.textContent?.includes('将选择发给教练')))
          document.body.dataset.stalePayment='true';
      }).observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['disabled']});
    });
    await button(p,/只查结果/).click();
    await ui(button(p,/讨论定位与执行方案/)).toBeVisible();
    await ui(p.getByText(/已核实 3 个/)).toBeVisible();
    await ui(pay(p)).toHaveCount(0);
    expect(await p.locator('body').getAttribute('data-stale-payment')).toBeNull();
  }finally{await close()}
},25000);

for(const scenario of ['enough','generate-first','keywords-first','continue-enough','third']) {
  it('restores only the latest choice: '+scenario,async()=>{
    const {page:p,close}=await start(390,'?second&keywords&short&cardfail&shared='+scenario);
    try{
      await button(p,/开始诊断与对标/).click();
      await button(p,/继续搜索对标账号/).click();
      const keyword=async()=>button(p,/确认关键词/).click();
      const chooseExisting=async()=>{
        await p.getByRole('radio',{name:/用现有 1 个/}).check();
        await button(p,/确认选择/).click();
      };
      if(scenario==='keywords-first'){
        await keyword();await ui(pay(p)).toBeEnabled();await chooseExisting();
      }else if(scenario==='generate-first'){
        await chooseExisting();await ui(pay(p)).toBeEnabled();await keyword();
      }else{
        if(scenario==='continue-enough')await button(p,/确认选择/).click();
        await sendText(p,'补足对标');
        await ui(p.getByText(/已核实 3 个/)).toBeVisible();
        if(scenario==='third'){
          await button(p,/核对无误/).click();
          await button(p,/讨论定位与执行方案/).click();
        }
        if(scenario!=='continue-enough')await keyword();
      }
      const expected=scenario==='keywords-first'?/我选择先用现有的/:scenario==='continue-enough'?/我选择继续找对标账号/:/我确认了这些关键词/;
      const verify=async(tab:Page)=>{
        await ui(pay(tab)).toBeEnabled();
        await ui(pay(tab).locator('..')).toContainText(expected);
      };
      await verify(p);
      await p.reload();await verify(p);
      const q=await another(p);await verify(q);
      await pay(q).click();
      await verify(q);await q.reload();await verify(q);
      await pay(q).dblclick();
      await sentOnce(q,'另一个窗口');
      await p.reload();
      await ui(p.getByRole('log').getByText(expected)).toHaveCount(1);
      await ui(pay(p)).toHaveCount(0);
      const saved=await p.evaluate(key=>JSON.parse(localStorage['coach-test:'+key]),scenario);
      const attempts=saved.posts.filter((x:{text:string})=>choiceText.test(x.text));
      expect(attempts).toHaveLength(2);
      expect(attempts.every((x:{text:string})=>expected.test(x.text))).toBe(true);
    }finally{await close()}
  },30000);
}
for(const kind of ['short','keywords'])it('scrolls to the restored retry once after layout: '+kind,async()=>{
  const {page:p,close}=await start(390,'?second&cardunknown&layoutlag&'+kind);
  try{
    await choose(p,kind);
    await pay(p).click();
    await ui(retry(p)).toBeEnabled();
    await p.addInitScript(()=>{
      const original=Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView=function(options){
        if(this.id==='coach-choice')document.body.dataset.moves=String(Number(document.body.dataset.moves||0)+1);
        original.call(this,options);
      };
    });
    await p.reload();
    await ui(retry(p)).toBeEnabled();
    await ui(p.getByText(kind==='short'?/已分析 24 条作品/:/生日蛋糕/).first()).toBeVisible();
    const area=p.locator('#coach-choice');
    await ui(area).toBeInViewport({ratio:1});
    await ui(p.locator('body')).toHaveAttribute('data-moves','1');
    await p.waitForTimeout(850);
    await ui(area).toBeInViewport({ratio:1});
    await p.locator('main').evaluate(el=>el.scrollTo({top:0,behavior:'instant'}));
    await p.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await p.waitForTimeout(1900);
    expect(await p.locator('body').getAttribute('data-moves')).toBe('1');
    expect(await p.evaluate(()=>window.scrollY)).toBe(0);
    expect(await p.locator('main').evaluate(el=>el.scrollTop)).toBe(0);
    await retry(p).click();
    await sentOnce(p);
  }finally{await close()}
},25000);

it('keeps the latest choice when a previous shortfall read finishes late',async()=>{
  const {page:p,close}=await start(390,'?second&keywords&short&shared=fast');
  try{
    await button(p,/开始诊断与对标/).click();
    await button(p,/继续搜索对标账号/).click();
    await p.getByRole('radio',{name:/用现有 1 个/}).check();
    await button(p,/确认选择/).click();
    await button(p,/确认关键词/).click();
    await ui(pay(p)).toBeEnabled();
    await p.waitForTimeout(700);
    await ui(pay(p).locator('..')).toContainText(/我确认了这些关键词/);
    await p.reload();
    await ui(pay(p).locator('..')).toContainText(/我确认了这些关键词/);
  }finally{await close()}
},20000);

const reread=(p:Page)=>p.locator('#coach-sources').getByRole('button',{name:'重新读取'});
const readNotice=(p:Page)=>p.locator('#coach-sources').getByText(/选择已保存，暂时没读到最新内容/);
for(const width of [390,1280])for(const step of ['second','third'])for(const kind of ['cards','shortfall']){
  it('choice read restores the confirmed '+kind+' on '+step+' at '+width,async()=>{
    const count=step==='second'?1:3;
    const keywords=kind==='cards';
    const {page:p,close}=await start(width,'?'+step+'&ready&'+(keywords?'keywords':'short')+'&read='+kind+'&fail='+(2*count));
    try{
      await button(p,keywords?/确认关键词/:/确认选择/).click();
      for(let i=0;i<count;i++){
        await ui(readNotice(p)).toBeVisible({timeout:2500});
        await ui(reread(p)).toBeEnabled();
        await ui(pay(p)).toHaveCount(0);
        await reread(p).click();
      }
      await ui(pay(p)).toBeEnabled();
      await ui(pay(p).locator('..')).toContainText(keywords?'我确认了这些关键词':'我选择继续找对标账号');
      expect((await state(p)).posts).toHaveLength(0);
      await pay(p).click();
      await sentOnce(p,'');
      expect((await state(p)).posts).toHaveLength(1);
    }finally{await close();}
  },20000);
}
for(const read of ['cards','shortfall','both'])it('choice read on first entry has a neutral recovery for '+read,async()=>{
  const {page:p,close}=await start(390,'?second&ready&keywords&short&initial&fail=2&read='+read);
  try{
    await ui(reread(p)).toBeEnabled({timeout:2500});
    await ui(p.locator('#coach-sources')).not.toContainText('选择已保存');
    await reread(p).click();
    await ui(button(p,/确认关键词/)).toBeEnabled();
    await ui(button(p,/确认选择/)).toBeEnabled();
    await ui(reread(p)).toHaveCount(0);
    expect((await state(p)).posts).toHaveLength(0);
  }finally{await close();}
});
for(const kind of ['cards','shortfall'])it('choice read shows progress only on slow reads and never offers the previous choice for '+kind,async()=>{
  const keywords=kind==='cards';
  const {page:p,close}=await start(390,'?second&ready&keywords&short&read='+kind+'&slow&fail=2');
  try{
    await button(p,keywords?/确认选择/:/确认关键词/).click();
    await ui(pay(p)).toBeEnabled();
    await button(p,keywords?/确认关键词/:/确认选择/).click();
    await ui(p.getByText(/选择已保存，正在读取最新内容/)).toBeVisible({timeout:1400});
    await ui(pay(p)).toHaveCount(0);
    await ui(readNotice(p)).toBeVisible();
    await ui(pay(p)).toHaveCount(0);
    await reread(p).click();
    await ui(p.getByText(/正在读取最新内容/)).toBeVisible();
    await ui(pay(p)).toBeEnabled();
    await ui(pay(p).locator('..')).toContainText(keywords?'我确认了这些关键词':'我选择继续找对标账号');
    expect((await state(p)).posts).toHaveLength(0);
  }finally{await close();}
},18000);
for(const label of [/确认关键词/,/确认选择/])it('choice read never claims a rejected confirmation was saved '+label,async()=>{
  const {page:p,close}=await start(1280,'?second&ready&keywords&short&rejectchoice');
  try{
    await button(p,label).click();
    await ui(p.getByText(/确认没有成功/)).toBeVisible();
    await ui(p.locator('#coach-sources')).not.toContainText('选择已保存');
    await ui(pay(p)).toHaveCount(0);
  }finally{await close();}
});

it('choice read does not flash a loading notice on an immediate response',async()=>{
  const {page:p,close}=await start(390,'?second&ready&short');
  try{
    await ui(button(p,/确认选择/)).toBeEnabled();
    await p.evaluate(()=>{
      new MutationObserver(()=>{
        if(document.querySelector('#coach-sources')?.textContent?.includes('正在读取最新内容'))
          document.body.dataset.flashed='true';
      }).observe(document.body,{childList:true,subtree:true,characterData:true});
    });
    await button(p,/确认选择/).click();
    await ui(pay(p)).toBeEnabled();
    expect(await p.locator('body').getAttribute('data-flashed')).toBeNull();
  }finally{await close();}
});

it('choice read after reload never pays or unlocks a pending retry on unverified data',async()=>{
  const {page:p,close}=await start(390,'?second&keywords&cardunknown');
  try{
    await choose(p,'keywords');
    await pay(p).click();
    await ui(retry(p)).toBeEnabled();
    const before=(await state(p)).posts;
    await p.goto(p.url()+'&initial&read=shortfall&fail=2');
    await ui(reread(p)).toBeEnabled();
    await ui(retry(p)).toBeDisabled();
    await ui(pay(p)).toHaveCount(0);
    await reread(p).click();
    await ui(retry(p)).toBeEnabled();
    await ui(p.locator('#coach-sources button:enabled').filter({hasText:'消耗积分'})).toHaveCount(1);
    expect((await state(p)).posts).toEqual(before);
    await retry(p).click();
    await sentOnce(p);
  }finally{await close();}
},20000);

it('choice read offers separate selection and search actions only after verification',async()=>{
  const {page:p,close}=await start(390,'?second&ready&unfinished&keywords&read=cards&fail=2');
  try{
    await ui(button(p,/继续搜索对标账号/)).toBeEnabled();
    await button(p,/确认关键词/).click();
    const charges=p.locator('#coach-sources button:enabled').filter({hasText:'消耗积分'});
    await ui(reread(p)).toBeEnabled();
    expect(await charges.count()).toBe(0);
    await reread(p).click();
    await ui(pay(p)).toBeEnabled();
    await ui(button(p,/^继续搜索对标账号 ·/)).toBeEnabled();
    expect(await charges.count()).toBe(2);
  }finally{await close();}
});

const reads=(p:Page,kind:string)=>p.evaluate(k=>Number(sessionStorage.getItem('reads:'+k)),kind);
for(const width of [390,1280])for(const kind of ['cards','shortfall']){
  const keyword=kind==='cards';
  const confirm=keyword?/确认关键词/:/确认选择/;
  const flags='?second&ready&keywords&short&read='+kind;
  it('choice feedback stays next to the confirmed '+kind+' without scrolling at '+width,async()=>{
    const {page:p,close}=await start(width,flags+'&fail=2');
    try{
      await ui(button(p,confirm)).toBeEnabled();
      await button(p,confirm).evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
      await p.evaluate(()=>{
        window.scrollTo=()=>{document.body.dataset.forced='true'};
        Element.prototype.scrollIntoView=()=>{document.body.dataset.forced='true'};
      });
      await button(p,confirm).click();
      await ui(readNotice(p)).toHaveCount(1);
      await ui(reread(p)).toHaveCount(1);
      await ui(readNotice(p)).toBeInViewport({ratio:1,timeout:1800});
      await ui(reread(p)).toBeInViewport({ratio:1,timeout:1800});
      expect(await reads(p,kind)).toBe(2);
      await reread(p).click();
      await ui(pay(p)).toBeEnabled();
      await ui(pay(p)).toBeInViewport({ratio:1});
      expect(await reads(p,kind)).toBe(3);
      expect(await p.locator('body').getAttribute('data-forced')).toBeNull();
      expect((await state(p)).posts).toHaveLength(0);
    }finally{await close();}
  },15000);
  for(const edge of ['start','end'] as const)it('choice feedback fits at '+edge+' for '+kind+' at '+width,async()=>{
    const {page:p,close}=await start(width,flags+'&fail=2');
    try{
      await ui(button(p,confirm)).toBeEnabled();
      await button(p,confirm).evaluate((el,block)=>el.scrollIntoView({block,behavior:'instant'}),edge);
      await button(p,confirm).click();
      await ui(readNotice(p)).toBeInViewport({ratio:1,timeout:2400});
      await ui(reread(p)).toBeInViewport({ratio:1,timeout:1600});
      await reread(p).click();
      await ui(pay(p)).toBeInViewport({ratio:1,timeout:2000});
    }finally{await close();}
  },12000);
  it('choice feedback silently retries one '+kind+' read at '+width,async()=>{
    const {page:p,close}=await start(width,flags+'&fail=1');
    try{
      await ui(button(p,confirm)).toBeEnabled();
      await p.evaluate(()=>{
        new MutationObserver(()=>{
          if(document.querySelector('#coach-sources')?.textContent?.includes('重新读取'))document.body.dataset.manual='true';
        }).observe(document.body,{subtree:true,childList:true});
      });
      await button(p,confirm).click();
      await ui(pay(p)).toBeEnabled({timeout:2500});
      expect(await reads(p,kind)).toBe(2);
      expect(await p.locator('body').getAttribute('data-manual')).toBeNull();
      expect((await state(p)).posts).toHaveLength(0);
    }finally{await close();}
  });
}
for(const kind of ['cards','shortfall'])it('choice feedback keeps verified controls stable during a background retry for '+kind,async()=>{
  const {page:p,close}=await start(390,'?second&ready&keywords&short&background&fail=1&read='+kind);
  try{
    await button(p,kind==='cards'?/确认关键词/:/确认选择/).click();
    await ui(pay(p)).toBeEnabled();
    await p.evaluate(()=>{
      const panel=document.querySelector('#coach-sources')!;
      const watched=Array.from(panel.querySelectorAll('button:enabled')).filter(b=>/确认选择|确认关键词|将选择发给教练/.test(b.textContent??''));
      if(watched.length!==2)throw Error('expected the paid button and the other card');
      new MutationObserver(()=>{
        if(watched.some(b=>!b.isConnected||b.hasAttribute('disabled'))||panel.textContent?.includes('重新读取'))
          document.body.dataset.changed='true';
      }).observe(panel,{subtree:true,attributes:true,childList:true});
    });
    await p.waitForTimeout(2100);
    expect(await p.locator('body').getAttribute('data-changed')).toBeNull();
    expect(await reads(p,kind)).toBe(3);
    expect((await state(p)).posts).toHaveLength(0);
  }finally{await close();}
});
for(const width of [390,1280])for(const mode of ['unopened','empty','draft','typed']){
  it('choice feedback gives a working direct search path for '+mode+' at '+width,async()=>{
    const {page:p,close}=await start(width,'?second&ready&unfinished&keywords');
    try{
      if(mode!=='unopened')await button(p,/开始诊断与对标/).click();
      if(mode==='draft')await reply(p).fill(draftText);
      await button(p,/确认关键词/).click();
      await ui(pay(p)).toBeEnabled();
      const search=button(p,/^继续搜索对标账号 ·/);
      await ui(search).toBeEnabled({timeout:1500});
      await ui(button(p,/切换到只续搜|改回发送选择/)).toHaveCount(0);
      const before=(await state(p)).posts.length;
      if(mode==='draft')await ui(button(p,/^发送 ·/)).toBeEnabled();
      expect(before).toBe(mode==='unopened'?0:1);
      if(mode==='typed'){
        await reply(p).fill('继续搜索对标账号');
        await button(p,/^发送 ·/).click();
      }else await search.click();
      await ui(p.getByText(/已核实 3 个/)).toBeVisible();
      const posts=(await state(p)).posts;
      expect(posts).toHaveLength(before+1);
      expect(posts.at(-1).text).toBe('继续搜索对标账号');
      if(mode==='draft')await ui(reply(p)).toHaveValue(draftText);
    }finally{await close();}
  },15000);
}

for(const width of [390,1280]){
  for(const flag of ['searchfail','searchlimit','searchunknown'])it('direct search preserves the exact draft on '+flag+' at '+width,async()=>{
    const {page:p,close}=await start(width,'?second&ready&unfinished&keywords&'+flag);
    try{
      await button(p,/开始诊断与对标/).click();
      await button(p,/确认关键词/).click();
      await ui(pay(p)).toBeEnabled();
      const draft='  手写的草稿\n没有提交  ';
      await reply(p).fill(draft);
      const search=button(p,/^继续搜索对标账号 ·/);
      await search.click();
      if(flag==='searchunknown'){
        await ui(retry(p)).toBeEnabled();
        await ui(search).toBeDisabled();
        await ui(button(p,/^发送 ·/)).toBeDisabled();
        await ui(pay(p)).toBeDisabled();
        await ui(search.locator('..').locator('#coach-choice')).toHaveCount(1);
        await ui(p.locator('button:enabled').filter({hasText:'消耗积分'})).toHaveCount(1);
        await p.reload();
        await ui(retry(p)).toBeEnabled();
        await retry(p).click();
        await ui(p.getByText(/已核实 3 个/)).toBeVisible();
        const {posts}=await state(p);
        expect(posts).toHaveLength(3);
        expect(posts[1].requestId).toBe(posts[2].requestId);
      }else{
        await ui(search).toBeEnabled();
        expect((await state(p)).posts).toHaveLength(2);
      }
      await ui(pay(p)).toBeEnabled();
      await ui(reply(p)).toHaveValue(draft,{timeout:1000});
    }finally{await close();}
  },15000);
  it('panel recovery follows no further after the user moves at '+width,async()=>{
    const {page:p,close}=await start(width,'?second&ready&keywords&read=cards&slow');
    try{
      await button(p,/确认关键词/).click();
      await ui(p.getByText(/选择已保存，正在读取/)).toBeVisible();
      const pane=p.locator('main');
      await pane.hover();
      await p.mouse.wheel(0,950);
      await p.waitForTimeout(350);
      expect(await pane.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
      expect(await p.evaluate(()=>window.scrollY)).toBe(0);
      const marker=p.locator('#coach-notes');
      const top=(await marker.boundingBox())!.y;
      await ui(pay(p)).toBeEnabled();
      await p.waitForTimeout(250);
      expect(await pay(p).evaluate(el=>el.parentElement!.style.paddingTop)).toBe('');
      expect(Math.abs((await marker.boundingBox())!.y-top)).toBeLessThan(1);
    }finally{await close();}
  },12000);
}

it('panel recovery keeps a retry without its original card',async()=>{
  const {page:p,close}=await start(390,'?second&keywords&cardunknown');
  try{
    await choose(p,'keywords');
    await pay(p).click();
    await ui(retry(p)).toBeEnabled();
    await p.goto(p.url().replace('&keywords',''));
    await ui(p.locator('[data-selection-card]')).toHaveCount(0);
    await ui(p.locator('#coach-sources #coach-choice')).toBeInViewport({ratio:1});
    await retry(p).click();
    await sentOnce(p);
  }finally{await close();}
},15000);

for(const mode of ['wheel','touchmove','keyboard','scrollbar','pane-scroll'])it('panel recovery respects '+mode+' during a pending reload',async()=>{
  const {page:p,close}=await start(390,'?second&short&cardunknown&layoutlag');
  try{
    await choose(p,'short');
    await pay(p).click();
    await ui(retry(p)).toBeEnabled();
    await p.reload();
    const pane=p.locator('main');
    await p.locator('#coach-choice').waitFor({state:'attached'});
    await pane.evaluate((el,kind)=>{
      if(kind==='keyboard')document.dispatchEvent(new KeyboardEvent('keydown',{key:'PageDown',bubbles:true}));
      else if(kind==='scrollbar')el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
      else if(kind!=='pane-scroll')el.dispatchEvent(new Event(kind,{bubbles:true}));
      el.scrollTop=30;
    },mode);
    await ui(retry(p)).toBeEnabled();
    await p.waitForTimeout(900);
    expect(await pane.evaluate(el=>el.scrollTop)).toBe(30);
    expect((await state(p)).posts).toHaveLength(3);
  }finally{await close();}
},16000);

for(const action of ['choice','search','draft'] as const)it('locks other sends while sending '+action,async()=>{
  const {page:p,close}=await start(390,'?second&ready&unfinished&keywords&sendlag');
  try{
    await button(p,/开始诊断与对标/).click();
    await button(p,/确认关键词/).click();
    await ui(pay(p)).toBeEnabled();
    const typed='这是我的补充说明';
    await reply(p).fill(action==='draft'?typed:draftText);
    const actions={choice:pay(p),search:button(p,/^继续搜索对标账号 ·/),draft:button(p,/^发送 ·/)};
    for(const b of Object.values(actions))await ui(b).toBeEnabled();
    await actions[action].dblclick();
    for(const b of Object.values(actions))await ui(b).toBeDisabled();
    await ui(p.getByRole('log').getByText(action==='choice'?choiceText:action==='search'?'继续搜索对标账号':typed)).toHaveCount(1);
    await ui(p.getByText('本轮尚未确认保存')).toHaveCount(0);
    await ui(reply(p)).toHaveValue(action==='draft'?'':draftText);
    expect((await state(p)).posts).toHaveLength(2);
  }finally{await close();}
},15000);

for(const width of [390,1280])for(const action of ['search','card'])for(const reason of ['limit','fail','credit','tools']){
  it('card failure '+action+' '+reason+' at '+width,async()=>{
    const code=reason==='credit'?'refuse=TURN_INSUFFICIENT_CREDITS':reason==='tools'?'refuse=RESEARCH_TOOLS_UNAVAILABLE':action+reason;
    const {page:p,close}=await start(width,'?second&ready&unfinished&keywords&'+code);
    try{
      await button(p,/开始诊断与对标/).click();
      const draft='  保留草稿\n  原文 ';
      await reply(p).fill(draft);
      await button(p,/确认关键词/).click();
      await ui(pay(p)).toBeEnabled();
      const send=action==='search'?button(p,/^继续搜索对标账号 ·/):pay(p);
      await send.evaluate(el=>el.scrollIntoView({block:'end'}));
      await send.click();
      await ui(send).toBeEnabled();
      const alert=send.locator('..').getByRole('alert');
      expect(await alert.count()).toBe(1);
      await ui(alert).toBeInViewport({ratio:1});
      const text=await alert.innerText();
      expect(text).toContain(action==='search'?'续搜没成功':'选择没发成');
      expect(text).toContain({limit:'太频繁',fail:'回复中断',credit:'积分不足',tools:'无法查询对标'}[reason]!);
      await ui(p.getByText(text,{exact:true})).toHaveCount(1);
      await ui(reply(p)).toHaveValue(draft);
      expect((await state(p)).posts).toHaveLength(2);
      if(reason==='tools'){
        await p.reload();
        await ui(send).toBeEnabled();
        await ui(p.getByText(text,{exact:true})).toHaveCount(0);
      }
      await send.click();
      await ui(p.getByText(text,{exact:true})).toHaveCount(0);
      await ui(reply(p)).toBeEnabled();
      await ui(reply(p)).toHaveValue(draft);
      expect((await state(p)).posts).toHaveLength(3);
    }finally{await close();}
  },15000);
}

it('card failure disappears when a different choice is confirmed',async()=>{
  const {page:p,close}=await start(390,'?second&ready&keywords&short&cardlimit');
  try{
    await button(p,/确认选择/).click();
    await pay(p).click();
    await ui(pay(p)).toBeEnabled();
    expect(await p.locator('[data-coach-actions] [role=alert]').count()).toBe(1);
    await button(p,/确认关键词/).click();
    await ui(p.getByText(/我确认了这些关键词/)).toBeVisible();
    await ui(p.getByRole('alert')).toHaveCount(0);
  }finally{await close();}
});
it('composer refusal stays at the input',async()=>{
  const {page:p,close}=await start(390,'?second&ready&keywords&refuse=TURN_INSUFFICIENT_CREDITS');
  try{
    await button(p,/开始诊断与对标/).click();
    await reply(p).fill('模拟普通消息');
    await button(p,/^发送 ·/).click();
    await ui(reply(p)).toHaveValue('模拟普通消息');
    expect(await p.getByText(/积分不足/).count()).toBe(1);
    await ui(p.locator('[data-coach-actions]')).not.toContainText('积分不足');
  }finally{await close();}
});
it('adding a keyword never reveals the previous action on a background read',async()=>{
  const {page:p,close}=await start(390,'?second&ready&keywords&short');
  try{
    await button(p,/确认选择/).click();
    await ui(pay(p)).toBeEnabled();
    const add=button(p,/^添加$/);
    await p.getByLabel('补充关键词').fill('店铺');
    await add.evaluate(el=>el.scrollIntoView({block:'end',behavior:'instant'}));
    await ui(pay(p)).not.toBeInViewport();
    await add.click();
    await p.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await p.waitForTimeout(1900);
    await ui(pay(p)).not.toBeInViewport({timeout:500});
    expect((await state(p)).posts).toHaveLength(0);
  }finally{await close();}
});

const settlementPage='?second&ready&unfinished&keywords&';
const costMessage=/核对费用|费用核对|核对报告费用|核对期间不能再发/;
const noSettlementLock=async(p:Page)=>{
  await ui(p.getByText(costMessage)).toHaveCount(0);
  await ui(button(p,/只查(报告)?结果/)).toHaveCount(0);
  await ui(retry(p)).toHaveCount(0);
};
for(const width of [390,1280]){
  it('pending cost does not lock search or change the draft at '+width,async()=>{
    const {page:p,close}=await start(width,settlementPage+'settle=fail&checks=100&shared=cost');
    try{
      await choose(p,'keywords');
      const draft='  没发的第一行\n  第二行 ';
      await reply(p).fill(draft);
      const search=button(p,/^继续搜索对标账号 ·/);
      await search.click();
      const alert=p.locator('[data-coach-actions]').getByRole('alert');
      await ui(alert).toContainText('续搜没成功。本轮回复中断');
      await ui(alert).toBeInViewport({ratio:1});
      await ui(p.getByText(/回复中断/)).toHaveCount(1);
      await p.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await ui(search).toBeEnabled();
      await ui(alert).toBeVisible();
      const q=await another(p);
      await p.reload();
      await p.bringToFront();
      for(const tab of [p,q]){
        await ui(pay(tab)).toBeEnabled();
        await ui(button(tab,/^继续搜索对标账号 ·/)).toBeEnabled();
        await ui(button(tab,/^发送 ·/)).toBeEnabled();
        await noSettlementLock(tab);
        await ui(tab.getByText(/回复中断/)).toHaveCount(0);
      }
      await ui(reply(p)).toHaveValue(draft);
      const before=await state(p);
      expect(before.posts).toHaveLength(2);
      await search.click();
      await ui(p.getByText(/已核实 3 个/)).toBeVisible();
      const after=await state(p);
      expect(after.posts).toHaveLength(3);
      expect(after.posts[2].requestId).not.toBe(before.posts[1].requestId);
      await ui(reply(p)).toHaveValue(draft);
    }finally{await close();}
  },16000);
  for(const outcome of ['fail','success']){
    const mode='&settle='+outcome+'&checks=100&shared=cost';
    it('pending cost on a choice: '+outcome+' at '+width,async()=>{
      const {page:p,close}=await start(width,settlementPage+mode);
      try{
        await choose(p,'keywords');
        await pay(p).click();
        if(outcome==='fail'){
          await ui(p.locator('[data-coach-actions]').getByRole('alert')).toContainText('选择没发成。本轮回复中断');
          await ui(pay(p)).toBeEnabled();
        }else{
          await sentOnce(p);
          await ui(p.getByText(/选择没发成/)).toHaveCount(0);
        }
        await noSettlementLock(p);
        await ui(button(p,/^继续搜索对标账号 ·/)).toBeEnabled();
        await ui(button(p,/^发送 ·/)).toBeEnabled();
        expect((await state(p)).posts).toHaveLength(2);
        const q=await another(p);
        if(outcome==='fail'){
          await ui(pay(q)).toBeEnabled();
          await pay(q).click();
        }
        await sentOnce(q,'另一个窗口');
        await p.reload();
        await sentOnce(p);
        expect((await state(p)).messages.filter((m:{content:string})=>choiceText.test(m.content))).toHaveLength(1);
      }finally{await close();}
    },15000);
    for(const [step,open] of [['first',/开始对话/],['second',/开始诊断与对标/],['third',/讨论定位与执行方案/]] as const){
      it('pending cost on typed '+step+' '+outcome+' at '+width,async()=>{
        const {page:p,close}=await start(width,'?ready&'+step+mode);
        try{
          await button(p,open).click();
          const original='  模拟普通消息 \n';
          await sendText(p,original);
          if(outcome==='fail'){
            await ui(p.getByText(/回复中断/)).toHaveCount(1);
            await ui(reply(p).locator('..')).toContainText('回复中断');
            if(step!=='first')await ui(p.locator('[data-coach-actions]')).not.toContainText('回复中断');
            await ui(reply(p)).toHaveValue(original);
          }else await ui(p.getByRole('log').getByText('模拟普通消息')).toHaveCount(1);
          const check=async(tab:Page)=>{
            await ui(button(tab,/^修改$/).first()).toBeEnabled();
            await ui(button(tab,/核对无误/)).toBeEnabled();
            await noSettlementLock(tab);
          };
          await check(p);
          const q=await another(p);
          await check(q);
          await p.reload();
          await check(p);
          await ui(reply(p)).toHaveValue(outcome==='fail'?original:'');
          expect((await state(p)).posts).toHaveLength(2);
          await button(p,/核对无误/).click();
          await ui(button(p,step==='first'?/开始诊断与对标/:step==='second'?/讨论定位与执行方案/:/生成完整报告/)).toBeEnabled();
        }finally{await close();}
      },16000);
    }
    it('pending cost on a closed report: '+outcome+' at '+width,async()=>{
      const {page:p,close}=await start(width,'?report'+mode);
      try{
        await button(p,/生成完整报告/).click();
        await button(p,/确认生成/).click();
        const check=async(tab:Page)=>{
          await ui(button(tab,outcome==='fail'?/重新生成/:/^定稿$/)).toBeEnabled();
          await noSettlementLock(tab);
        };
        await check(p);
        const q=await newTab(p);
        await check(q);
        await p.reload();
        await check(p);
        const reads=await p.evaluate(()=>sessionStorage.reportReads);
        await p.waitForTimeout(3300);
        expect(await p.evaluate(()=>sessionStorage.reportReads)).toBe(reads);
        expect((await state(p)).posts).toHaveLength(1);
      }finally{await close();}
    },18000);
  }
  it('pending cost with a saved partial reply never offers the choice twice at '+width,async()=>{
    const {page:p,close}=await start(width,settlementPage+'settle=cut&checks=100');
    try{
      await choose(p,'keywords');
      await pay(p).click();
      await sentOnce(p);
      await noSettlementLock(p);
      const reads=(await state(p)).checks;
      await p.waitForTimeout(2300);
      expect((await state(p)).checks).toBe(reads);
      await p.reload();
      await sentOnce(p);
      await ui(p.getByText(/选择没发成/)).toHaveCount(0);
      expect((await state(p)).posts).toHaveLength(2);
    }finally{await close();}
  },12000);
  for(const outcome of ['uncertain','active'])it('does not release an unconfirmed turn after a stream error: '+outcome+' at '+width,async()=>{
    const {page:p,close}=await start(width,settlementPage+'settle='+outcome);
    try{
      await choose(p,'keywords');
      await pay(p).click();
      for(let i=0;i<2;i++){
        await ui(button(p,/只查结果/)).toBeEnabled();
        await ui(retry(p)).toHaveCount(0);
        await ui(p.locator('button:enabled').filter({hasText:'消耗积分'})).toHaveCount(0);
        await ui(p.getByText(/选择没发成/)).toHaveCount(0);
        await button(p,/只查结果/).click();
        await ui(reply(p)).toHaveValue(draftText);
        expect((await state(p)).posts).toHaveLength(2);
        if(i===0)await p.reload();
      }
    }finally{await close();}
  },16000);
  for(const [mode,reason] of [['refuse=TURN_OPEN_FAILED','服务未接受'],['settle=fail','回复中断']]){
    it('opening gives just one instruction '+mode+' at '+width,async()=>{
      const {page:p,close}=await start(width,'?first&opening&'+mode);
      try{
        await button(p,/开始对话/).click();
        await ui(reply(p)).toBeEnabled();
        await ui(p.getByText(/请直接输入第一句话/)).toHaveCount(1);
        await ui(p.locator('body')).toContainText(reason!);
        await ui(p.getByText(/请重试|查看最新对话|稍后重试/)).toHaveCount(0);
        await ui(p.getByRole('status').filter({hasText:reason!})).toContainText('请直接输入第一句话。');
        await noSettlementLock(p);
      }finally{await close();}
    });
  }
}
it('preserves the failure on focus and clears it on a new send',async()=>{
  const {page:p,close}=await start(390,settlementPage+'refuse=TURN_OPEN_FAILED');
  try{
    await choose(p,'keywords');
    await pay(p).click();
    const alert=p.locator('[data-coach-actions]').getByRole('alert');
    await ui(alert).toContainText('选择没发成');
    await p.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await ui(pay(p)).toBeEnabled();
    await ui(alert).toContainText('选择没发成',{timeout:1000});
    await ui(alert).not.toContainText('刷新');
    await pay(p).click();
    await sentOnce(p);
    await ui(alert).toHaveCount(0);
  }finally{await close();}
});
for(const [code,expected] of [
  ['openedError=TURN_PROVIDER_LIMIT_UNAVAILABLE','并发上限'],
  ['openedError=TURN_CALL_LIMIT','本轮调用次数'],
  ['openedError=TURN_INPUT_TOO_LARGE','整段对话'],
  ['refuse=TURN_STOP_LOSS_CONFIG','配置有误'],
  ['refuse=TURN_CREDIT_ACCOUNT_REVIEW','提交工单'],
] as const)it('explains the exact failure code '+code,async()=>{
  const {page:p,close}=await start(390,settlementPage+code);
  try{
    await choose(p,'keywords');
    await pay(p).click();
    const alert=p.locator('[data-coach-actions]').getByRole('alert');
    await ui(alert).toContainText(expected);
    await ui(alert).not.toContainText(/服务用量已达上限|刷新|联系支持人员/);
    await ui(reply(p)).toHaveValue(draftText);
  }finally{await close();}
});

const resumeButton=(p:Page)=>button(p,/充值后继续/);
for(const width of [390,1280]){
  for(const mode of ['resumefail','resumeunknown'])it('credit pause cross tab '+mode+' at '+width,async()=>{
    const {page:p,close}=await start(width,'?first&ready&pause=opening&shared=held&'+mode);
    try{
      await button(p,/开始对话/).click();
      await ui(resumeButton(p)).toBeEnabled();
      const q=await newTab(p);
      await ui(q.getByRole('log')).toContainText('已经写好的回复');
      await resumeButton(q).click();
      if(mode==='resumefail'){
        await ui(q.locator('body')).toContainText('等额度恢复');
        await ui(q.getByRole('log')).toContainText('已经写好的回复');
        await q.evaluate(()=>window.dispatchEvent(new Event('focus')));
        await ui(q.locator('body')).toContainText('等额度恢复');
      }else{
        await ui(resumeButton(q)).toHaveCount(0);
        await ui(button(q,/只查结果/)).toBeEnabled();
        await q.reload();
        await button(q,/只查结果/).click();
        await ui(button(q,/重试同一请求|充值后继续/)).toHaveCount(0);
        await ui(button(q,/^发送 ·/)).toBeDisabled();
        await ui(q.getByRole('log')).toContainText('已经写好的回复');
      }
      expect((await state(q)).posts).toHaveLength(2);
    }finally{await close();}
  });
  it('credit pause cross-tab card failure keeps the draft, preview and original action at '+width,async()=>{
    const {page:p,close}=await start(width,settlementPage+'pause=card&shared=refusal&resumefail=TURN_CALL_UNKNOWN');
    try{
      await choose(p,'keywords');
      const draft='  保留草稿\n 第二行 ';
      await reply(p).fill(draft);
      await pay(p).click();
      await ui(resumeButton(p)).toBeEnabled();
      const q=await newTab(p);
      await resumeButton(q).click();
      await ui(q.locator('body')).toContainText('回复中断');
      await ui(q.getByText(/直接输入第一句话/)).toHaveCount(0);
      await ui(q.getByRole('log')).toContainText('已经写好的回复');
      await p.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await ui(p.locator('[data-coach-actions]')).toContainText('回复中断');
      await ui(p.getByRole('log')).toContainText('已经写好的回复');
      await ui(reply(p)).toHaveValue(draft);
      expect((await state(q)).posts.filter((post:{kind:string})=>post.kind==='resume')).toHaveLength(1);
    }finally{await close();}
  });
  it('credit pause missing metadata is read only and preserves the streamed reply at '+width,async()=>{
    const {page:p,close}=await start(width,'?first&ready&pause=opening&pausereadfail');
    try{
      await button(p,/开始对话/).click();
      await ui(p.locator('body')).toContainText('暂时读不到暂停记录');
      await ui(p.getByRole('log')).toContainText('已经写好的回复');
      await button(p,/只查结果/).click();
      await ui(resumeButton(p)).toBeEnabled();
      expect((await state(p)).posts).toHaveLength(1);
    }finally{await close();}
  });
  for(const action of ['card','search'])it('credit pause '+action+' resumes once in two tabs at '+width,async()=>{
    const {page:p,close}=await start(width,settlementPage+'pause='+action+'&shared=pause&empty');
    try{
      await choose(p,'keywords');
      const draft='  未发草稿\n  第二行 ';
      await reply(p).fill(draft);
      await (action==='card'?pay(p):button(p,/^继续搜索对标账号 ·/)).click();
      const area=p.locator('[data-coach-actions]');
      await ui(area.getByRole('button',{name:/充值后继续/})).toBeInViewport({ratio:1});
      await ui(area).toContainText('积分不足');
      await ui(area.getByRole('link',{name:/充值/})).toHaveAttribute('href','/app/profile?tab=subscription');
      await ui(p.getByRole('log')).toContainText('已经写好的回复');
      await ui(button(p,/^发送 ·/)).toBeDisabled();
      await ui(button(p,/^继续搜索对标账号 ·/)).toBeDisabled();
      await ui(pay(p)).toBeDisabled();
      await resumeButton(p).click();
      await ui(area).toContainText('补足');
      await ui(reply(p)).toHaveValue(draft);
      await p.reload();
      await ui(resumeButton(p)).toBeInViewport({ratio:1});
      await button(p,/模拟充值到账/).click();
      const q=await newTab(p);
      await ui(resumeButton(q)).toBeEnabled();
      await Promise.all([p,q].map(t=>resumeButton(t).evaluate(el=>(el as HTMLButtonElement).click())));
      for(const tab of [p,q]){
        await ui(resumeButton(tab)).toHaveCount(0);
        await ui(tab.getByRole('log').getByText('已经写好的回复。')).toHaveCount(1);
        await ui(tab.getByRole('log').getByText(action==='card'?choiceText:'继续搜索对标账号')).toHaveCount(1);
      }
      await ui(reply(p)).toHaveValue(draft);
      if(action==='card')await sentOnce(p,draft);
      expect((await state(p)).resumed).toBe(1);
      expect((await state(p)).posts.filter((v:{kind:string})=>v.kind==='mentor')).toHaveLength(2);
    }finally{await close();}
  },18000);
  for(const [step,open] of [['first',/开始对话/],['second',/开始诊断与对标/],['third',/讨论定位与执行方案/]] as const){
    it('credit pause typed '+step+' at '+width,async()=>{
      const {page:p,close}=await start(width,'?ready&'+step+'&pause=message&shared=typed');
      try{
        await button(p,open).click();
        await sendText(p,'  模拟普通消息 \n');
        await ui(resumeButton(p)).toBeInViewport({ratio:1});
        await ui(reply(p).locator('..')).toContainText('积分不足');
        await ui(button(p,/^修改$/).first()).toBeEnabled();
        await ui(button(p,/核对无误/)).toBeEnabled();
        await p.reload();
        await ui(resumeButton(p)).toBeInViewport({ratio:1});
        await resumeButton(p).click();
        await ui(p.getByRole('log').getByText('模拟普通消息')).toHaveCount(1);
        await ui(resumeButton(p)).toHaveCount(0);
        await ui(reply(p)).toHaveValue('');
      }finally{await close();}
    },14000);
  }
  for(const [code,reason] of [['TURN_INSUFFICIENT_CREDITS','补足'],['TURN_NEW_CALLS_PAUSED','等服务恢复'],['STOP_LOSS_REACHED','等额度恢复']] as const)
    it('opening gate '+code+' at '+width,async()=>{
      const {page:p,close}=await start(width,'?first&opening&refuse='+code);
      try{
        await button(p,/开始对话/).click();
        await ui(p.locator('body')).toContainText(reason);
        await ui(p.getByText(/直接输入第一句话/)).toHaveCount(0);
        await p.reload();
        await ui(reply(p)).toBeVisible();
        await ui(p.locator('body')).toContainText(reason);
        await ui(p.getByText(/直接输入第一句话/)).toHaveCount(0);
      }finally{await close();}
    });
  it('credit pause opening survives reload and a lost resume response at '+width,async()=>{
    const {page:p,close}=await start(width,'?first&ready&pause=opening&resumelost');
    try{
      await button(p,/开始对话/).click();
      await ui(resumeButton(p)).toBeInViewport({ratio:1});
      await p.reload();
      await resumeButton(p).click();
      await ui(resumeButton(p)).toHaveCount(0);
      await ui(p.getByRole('log').getByText('已经写好的回复。')).toHaveCount(1);
      await ui(reply(p)).toBeEnabled();
      expect((await state(p)).posts).toHaveLength(2);
    }finally{await close();}
  });
  it('credit pause keeps the lock on a lost receipt and failed read at '+width,async()=>{
    const {page:p,close}=await start(width,'?first&ready&pause=opening&resumelost&resumereadfail');
    try{
      await button(p,/开始对话/).click();
      await resumeButton(p).click();
      await ui(p.getByText(/暂时读不到最新资料/).first()).toBeVisible();
      await ui(button(p,/^修改$/).first()).toBeDisabled();
      await ui(resumeButton(p)).toHaveCount(0);
      await button(p,/只查结果/).first().click();
      await ui(p.getByRole('log').getByText('已经写好的回复。')).toHaveCount(1);
      await ui(button(p,/^修改$/).first()).toBeEnabled();
      expect((await state(p)).posts).toHaveLength(2);
    }finally{await close();}
  });
  it('uses the pause id recovered just before the server closes on save at '+width,async()=>{
    const {page:p,close}=await start(width,'?second&ready&pause=message&lostopen&emptyreply&pausereadfail&serverclose');
    try{
      await button(p,/开始诊断与对标/).click();
      await sendText(p,'模拟普通消息');
      await ui(p.getByText(/暂时读不到暂停记录/)).toBeVisible();
      await button(p,/^修改$/).first().click();
      await p.getByLabel('诊断',{exact:true}).fill('保留修改');
      await button(p,/保存笔记/).click();
      await ui(p.getByText('保留修改')).toBeVisible();
      await ui(reply(p)).toHaveValue('模拟普通消息');
      await ui(button(p,/^发送 ·/)).toBeEnabled();
      await ui(button(p,/只查结果|重试同一请求/)).toHaveCount(0);
      expect((await state(p)).posts).toHaveLength(2);
      expect((await state(p)).finished).toBe(1);
    }finally{await close();}
  },18000);
  it('recovers a replayed opening failure after a note edit in another tab at '+width,async()=>{
    const {page:p,close}=await start(width,'?second&ready&openfail&editedopening&shared=editedopening');
    try{
      await button(p,/开始诊断与对标/).click();
      await ui(reply(p)).toBeEnabled();
      await button(p,/^修改$/).first().click();
      await p.getByLabel('诊断',{exact:true}).fill('保留修改');
      await button(p,/保存笔记/).click();
      await ui(p.getByText('保留修改')).toBeVisible();
      const q=await newTab(p);
      await button(q,/开始诊断与对标/).click();
      await ui(q.getByText(/请直接输入第一句话/)).toHaveCount(1);
      await ui(reply(q)).toBeEnabled();
      await q.reload();
      await ui(reply(q)).toBeEnabled();
      const posts=(await state(q)).posts;
      expect(posts).toHaveLength(2);
      expect(posts[1].requestId).toBe(posts[0].requestId);
      expect(posts[1].coach.version).toBeGreaterThan(posts[0].coach.version);
      await sendText(q,'自己输入第一句话');
      await ui(q.getByRole('log').getByText('自己输入第一句话')).toBeVisible();
      await ui(q.getByRole('log').getByText('请核对平台和对标来源。')).toBeVisible();
      await ui(reply(q)).toBeEnabled();
      expect((await state(q)).posts).toHaveLength(3);
    }finally{await close()}
  },20000);
  it('crosses a resumed choice failure after an edit in another tab at '+width,async()=>{
    const {page:p,close}=await start(width,'?second&ready&keywords&pause=card&resumefail=TURN_RATE_LIMITED&editedchoice&shared=carried');
    try{
      await choose(p,'keywords');
      await pay(p).click();
      await button(p,/充值后继续/).click();
      await ui(pay(p)).toBeEnabled();
      await button(p,/^修改$/).first().click();
      await p.getByLabel('诊断',{exact:true}).fill('保留修改');
      await button(p,/保存笔记/).click();
      await ui(p.getByText('保留修改')).toBeVisible();
      const q=await another(p);
      await pay(q).click();
      await sentOnce(q,'另一个窗口');
      const posts=(await state(q)).posts;
      expect(posts).toHaveLength(5);
      expect(posts[2].resumeOf).toBe(2);
      expect(posts[3].requestId).toBe(posts[1].requestId);
      expect(posts[3].coach.version).toBeGreaterThan(posts[1].coach.version);
      expect(posts[4].requestId).not.toBe(posts[1].requestId);
    }finally{await close()}
  },20000);
  it('crosses a verified choice failure after an edit in another tab at '+width,async()=>{
    const {page:p,close}=await start(width,'?second&ready&keywords&cardfail&editedchoice&shared=editedchoice');
    try{
      await choose(p,'keywords');
      await pay(p).click();
      await ui(pay(p)).toBeEnabled();
      await button(p,/^修改$/).first().click();
      await p.getByLabel('诊断',{exact:true}).fill('保留修改');
      await button(p,/保存笔记/).click();
      await ui(p.getByText('保留修改')).toBeVisible();
      const q=await another(p);
      await pay(q).click();
      await sentOnce(q,'另一个窗口');
      const posts=(await state(q)).posts;
      expect(posts).toHaveLength(4);
      expect(posts[2].requestId).toBe(posts[1].requestId);
      expect(posts[2].coach.version).toBeGreaterThan(posts[1].coach.version);
      expect(posts[3].requestId).not.toBe(posts[1].requestId);
    }finally{await close()}
  },20000);
  for(const lost of [true,false])it('keeps two different pauses separate, lost id '+lost+' at '+width,async()=>{
    const {page:p,close}=await start(width,'?second&ready&pause=message&emptyreply&serverclose&later&laterpause&shared=secondpause'+(lost?'&lostopen&nodetails':''));
    try{
      await button(p,/开始诊断与对标/).click();
      await sendText(p,'  模拟普通消息  ');
      if(lost)await ui(p.getByText(/暂时读不到暂停记录/)).toBeVisible();
      else await ui(button(p,/充值后继续/)).toBeEnabled();
      const q=await newTab(p);
      await button(q,/^修改$/).first().click();
      await q.getByLabel('诊断',{exact:true}).fill('保留修改');
      await button(q,/保存笔记/).click();
      await ui(q.getByText('保留修改')).toBeVisible();
      await sendText(q,'另一页也暂停');
      await ui(button(q,/充值后继续/)).toBeEnabled();
      await p.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await ui(reply(p)).toHaveValue('  模拟普通消息  ');
      await ui(button(p,/^发送 ·/)).toBeDisabled();
      await button(p,/充值后继续/).click();
      await ui(button(p,/^发送 ·/)).toBeEnabled();
      await ui(reply(p)).toHaveValue('  模拟普通消息  ');
      const posts=(await state(p)).posts;
      expect(posts).toHaveLength(4);
      expect(posts[3]).toMatchObject({kind:'resume',resumeOf:3});
    }finally{await close()}
  },22000);
  for(const lost of [true,false])it('matches original after another tab saves and sends, lost id '+lost+' at '+width,async()=>{
    const {page:p,close}=await start(width,'?second&ready&pause=message&emptyreply&serverclose&later&shared=later'+(lost?'&lostopen&nodetails':''));
    try{
      await button(p,/开始诊断与对标/).click();
      await sendText(p,'模拟普通消息');
      if(lost)await ui(p.getByText(/暂时读不到暂停记录/)).toBeVisible();
      else await ui(button(p,/充值后继续/)).toBeEnabled();
      const q=await newTab(p);
      await button(q,/^修改$/).first().click();
      await q.getByLabel('诊断',{exact:true}).fill('保留修改');
      await button(q,/保存笔记/).click();
      await ui(q.getByText('保留修改')).toBeVisible();
      await sendText(q,'另一页已发');
      await ui(q.getByText('另一页已发',{exact:true})).toBeVisible();
      await p.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await ui(reply(p)).toHaveValue('模拟普通消息');
      await ui(button(p,/^发送 ·/)).toBeEnabled();
      const posts=await p.evaluate(()=>JSON.parse(localStorage.getItem('coach-test:later')!).posts);
      expect(posts).toHaveLength(3);
      expect(posts.slice(1).map((post:{text:string})=>post.text)).toEqual(['模拟普通消息','另一页已发']);
    }finally{await close();}
  },18000);
  for(const mode of ['self','other','wrongroot'])it('checks exact closed root without details '+mode+' at '+width,async()=>{
    const {page:p,close}=await start(width,'?second&ready&pause=message&lostopen&emptyreply&nodetails&serverclose&shared=root&'+mode);
    try{
      await button(p,/开始诊断与对标/).click();
      await sendText(p,'模拟普通消息');
      await ui(p.getByText(/暂时读不到暂停记录/)).toBeVisible();
      const q=mode==='other'?await newTab(p):p;
      await button(q,/^修改$/).first().click();
      await q.getByLabel('诊断',{exact:true}).fill('保留修改');
      await button(q,/保存笔记/).click();
      await ui(q.getByText('保留修改')).toBeVisible();
      if(q!==p)await p.evaluate(()=>window.dispatchEvent(new Event('focus')));
      if(mode==='wrongroot'){
        await ui(button(p,/只查结果/)).toBeEnabled();
        await ui(reply(p)).toHaveValue('');
        await ui(button(p,/^发送 ·/)).toBeDisabled();
      }else{
        await ui(reply(p)).toHaveValue('模拟普通消息');
        await ui(button(p,/^发送 ·/)).toBeEnabled();
        await ui(button(p,/只查结果|重试同一请求/)).toHaveCount(0);
      }
      expect((await state(p)).posts).toHaveLength(2);
      expect((await state(q)).finished).toBe(1);
    }finally{await close();}
  },18000);
  it('reconfirmed prerequisite never revives a pause at '+width,async()=>{
    const {page:p,close}=await start(width,'?second&ready&pause=message&reconfirmed&missed');
    try{
      await button(p,/开始诊断与对标/).click();
      await sendText(p,'模拟普通消息');
      await ui(resumeButton(p)).toBeEnabled();
      await p.reload();
      await ui(button(p,/只查结果/)).toBeEnabled();
      await ui(resumeButton(p)).toHaveCount(0);
      await button(p,/只查结果/).click();
      await expect.poll(async()=>(await state(p)).finished).toBe(1);
      expect((await state(p)).posts).toHaveLength(2);
    }finally{await close();}
  },18000);
  for(const action of ['save','confirm','resolve'])it('new pause before '+action+' at '+width,async()=>{
    const {page:p,close}=await start(width,'?ready&pause=message&shared=newpause&second');
    try{
      await button(p,/开始诊断与对标/).click();
      if(action==='resolve')await sendText(p,'每周两小时');
      const q=await newTab(p);
      if(action==='save'){
        await button(p,/^修改$/).first().click();
        await p.getByLabel('诊断',{exact:true}).fill('保留修改');
        await ui(p.getByText('保存不会发送消息或扣积分')).toHaveCount(0);
      }
      const operation=button(p,action==='save'?/保存笔记/:action==='confirm'?/核对无误/:/采用更正/);
      await ui(operation).toBeEnabled();
      await operation.evaluate(el=>el.scrollIntoView({block:'center'}));
      // Even a pause between preflight and the write cannot turn a "no charge" promise into a settlement.
      const notice=operation.locator('../..').getByText(/若教练回复刚在其他窗口暂停/).first();
      await ui(notice).toBeInViewport({ratio:1});
      await sendText(q,'模拟普通消息');
      await ui(resumeButton(q)).toBeEnabled();
      await operation.click();
      await ui(operation.locator('../..')).toContainText('原回复无法继续');
      await ui(operation.locator('../..').getByText(/原回复无法继续/).first()).toBeInViewport({ratio:1});
      await ui(operation).toBeInViewport({ratio:1});
      expect((await state(q)).finished).toBeFalsy();
      await operation.click();
      await expect.poll(async()=>(await state(p)).finished).toBe(1);
      expect((await state(p)).posts).toHaveLength(action==='resolve'?3:2);
    }finally{await close();}
  },18000);
  for(const mode of ['confirm','resolve','missed','savefail','emptyreply','finishlost','notelost','emptyreply&lostopen'])it('credit pause change '+mode+' at '+width,async()=>{
    const third=mode==='confirm';
    const {page:p,close}=await start(width,'?ready&pause=message&shared=edit&'+(third?'third':'second')+'&'+mode);
    try{
      await button(p,third?/讨论定位与执行方案/:/开始诊断与对标/).click();
      if(mode==='resolve')await sendText(p,'每周两小时');
      await sendText(p,'模拟普通消息');
      await ui(resumeButton(p)).toBeEnabled();
      const q=await newTab(p);
      await ui(resumeButton(q)).toBeEnabled();
      if(third||mode==='resolve'){
        const operation=button(p,third?/核对无误/:/采用更正/);
        await operation.evaluate(el=>el.scrollIntoView({block:'center'}));
        await ui(operation.locator('..')).toContainText('原回复无法继续');
        await operation.click();
        if(third)await ui(button(p,/生成完整报告/)).toBeEnabled();
        else await ui(p.getByText('每周两小时',{exact:true}).first()).toBeVisible();
      }else{
        await button(p,/^修改$/).first().click();
        await p.getByLabel('诊断',{exact:true}).fill('保留修改');
        if(mode==='savefail')await button(p,/保存笔记/).evaluate(el=>el.scrollIntoView({block:'end'}));
        await button(p,/保存笔记/).click();
        if(mode==='savefail'){
          const feedback=button(p,/保存笔记/).locator('../..').getByRole('alert');
          await ui(feedback).toContainText('输入仍保留');
          await ui(feedback).toBeInViewport({ratio:1});
          await ui(button(p,/保存笔记/)).toBeInViewport({ratio:1});
          await ui(button(p,/取消修改/)).toBeInViewport({ratio:1});
          await ui(button(p,/取消/).first()).toBeEnabled();
          await button(p,/取消/).first().click();
          await resumeButton(p).click();
          await ui(resumeButton(p)).toHaveCount(0);
          expect((await state(p)).resumed).toBe(1);
          return;
        }
        await ui(p.getByText('保留修改')).toBeVisible();
        if(mode.startsWith('emptyreply'))await ui(reply(p)).toHaveValue('模拟普通消息');
        if(mode==='missed'){
          await expect.poll(async()=>(await state(p)).omitted).toBe(true);
          await p.reload();
        }
      }
      await ui(resumeButton(p)).toHaveCount(0);
      await q.reload();
      await ui(resumeButton(q)).toHaveCount(0);
      if(third)await ui(button(q,/生成完整报告/)).toBeEnabled();
      const stored=await state(q);
      expect(stored.finished).toBe(1);
      expect(stored.active).toBeFalsy();
      expect(stored.posts).toHaveLength(mode==='resolve'?3:2);
      expect(stored.messages.filter((m:{content:string})=>m.content.includes('已经写好的回复'))).toHaveLength(mode.startsWith('emptyreply')?0:1);
    }finally{await close();}
  },18000);
  it('credit pause allows edits and confirmation but not a stale resume at '+width,async()=>{
    const {page:p,close}=await start(width,'?second&ready&pause=message');
    try{
      await button(p,/开始诊断与对标/).click();
      await sendText(p,'模拟普通消息');
      await ui(resumeButton(p)).toBeEnabled();
      await button(p,/^修改$/).first().click();
      await p.getByLabel('诊断',{exact:true}).fill('先核对可用时间');
      const save=button(p,/保存笔记/);
      await save.scrollIntoViewIfNeeded();
      await ui(save.locator('../..')).toContainText('原回复无法继续');
      await ui(p.getByText(/原回复无法继续/).first()).toBeInViewport({ratio:1});
      await save.click();
      await ui(p.getByText('先核对可用时间')).toBeVisible();
      await ui(resumeButton(p)).toHaveCount(0);
      await ui(p.getByRole('log')).toContainText('已经写好的回复');
      await button(p,/核对无误/).click();
      await ui(p.getByText(/笔记或步骤已变化/)).toHaveCount(0);
      expect((await state(p)).finished).toBe(1);
      await ui(p.getByRole('log')).not.toContainText('已经写好的回复');
      expect((await state(p)).confirms).toHaveLength(1);
      expect((await state(p)).posts).toHaveLength(2);
    }finally{await close();}
  });
  for(const mode of ['','&refunded'])it('refund evidence '+width+mode,async()=>{
    const {page:p,close}=await start(width,'?report&settle=fail'+mode);
    try{
      await button(p,/生成完整报告/).click();
      await button(p,/确认生成/).click();
      await ui(button(p,/重新生成/)).toBeEnabled();
      await ui(p.getByText(/已全额退回/)).toHaveCount(0);
      await ui(p.getByText(/上次报告实扣 0 积分/)).toHaveCount(mode?1:0);
    }finally{await close();}
  });
}
