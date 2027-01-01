/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { afterEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { coachEnabled, interviewStep, coachAccess, admitCoach } from './coachAccess';
import { checkCoachCard, coachNotes, fixedQuestionCard, fixedQuestionFor } from './turn/fixedQuestions';
import { answeredText, mentorAnsweredCard, mentorReplyBody } from './turn/mentorInput';
import { agentTurnBody } from '../shared/agentTurn';
import { handleTurnRequest, type TurnHttpDeps } from './turn/http';
import { captureHostContext } from './opc/captureContext';

const actor = randomUUID(), moduleId = randomUUID(), stepId = 'about';
const env = { NODE_ENV: 'development', SIM_ORIGIN: 'http://127.0.0.1:18001', NEXT_PUBLIC_APP_URL: 'http://127.0.0.1:18002',
  V3_RUNTIME_LOCAL_ENDPOINT: 'http://127.0.0.1:18003', NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:18003',
  TURN_DATABASE_HOST: '127.0.0.1:18003', SIM_KEEP_COMPILED: '1' };
const schema = ['assets', 'platforms', 'benchmarks', 'goal', 'track', 'audience', 'resources']
  .map(id => ({ id, title: id, required: true, profileKey: id, elicitation: 'user_fact' as const }));
const workflow = { id: 'positioning', steps: [{id: stepId, dependsOn: [], information: schema}] };
const row = { id: 'mentor', moduleId, workflow };
const mocks = vi.hoisted(() => ({ setting: vi.fn(), allowed: vi.fn(), catalog: vi.fn(), list: vi.fn(), read: vi.fn() }));
vi.mock('./turn/settings/pageSettings', () => ({readSettingRow:mocks.setting}));
vi.mock('./firstLoopAccess', async original => ({
  ...await original<typeof import('./firstLoopAccess')>(), simulationAllowed: mocks.allowed,
}));
vi.mock('./artifacts/workbench', () => ({ workbenchService: () => ({catalog:mocks.catalog}) }));
vi.mock('./opc/businessArchive', () => ({ listBusinesses:mocks.list }));
vi.mock('./opc/service', () => ({ opcService: () => ({ read:mocks.read }) }));
vi.mock('./turn/mentorSkill', () => ({ mentorSkillAvailable:async () => true }));
const local = () => {
  mocks.setting.mockResolvedValue({data:{value:{enabled:true,actor,moduleId}}});
  for (const [k,v] of Object.entries(env)) vi.stubEnv(k,v); };
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

it('requires all loopback bindings, opt-in, dedicated actor and stable field IDs', () => {
  local();
  expect(coachEnabled()).toBe(true);
  for (const k of Object.keys(env)) {
    vi.stubEnv(k,'');
    if (k === 'V3_RUNTIME_LOCAL_ENDPOINT') expect(() => coachEnabled()).toThrow();
    else expect(coachEnabled(),k).toBe(false);
    local();
  }
  vi.stubEnv('VERCEL','1');
  expect(coachEnabled()).toBe(false);
  expect(interviewStep(workflow)).toBe(stepId);
  expect(interviewStep({ ...workflow,id:'sim-blank-seven' })).toBeNull();
  expect(interviewStep({ ...workflow, steps:[{ ...workflow.steps[0], information:[...schema.slice(1), schema[2]] }] })).toBeNull();
});

it('rejects expired membership, zero or multiple matches, and invalid draft ownership', async () => {
  local();
  const admin = {} as never;
  const access = () => coachAccess(admin,admin,actor);
  mocks.allowed.mockResolvedValue(false);
  expect(await access()).toBeNull();
  expect(mocks.catalog).not.toHaveBeenCalled();
  mocks.allowed.mockResolvedValue(true);
  mocks.list.mockResolvedValue([]);
  const catalog = (rows: typeof row[]) => mocks.catalog.mockImplementation(async (_, raw) => {raw(rows);return rows;});
  catalog([]);
  expect(await access()).toBeNull();
  catalog([row,{...row,id:'second'}]);
  expect(await access()).toBeNull();
  catalog([row]);
  expect(await access()).toMatchObject({actor,moduleId,stepId,registration:'mentor'});
  const coach = { draftId:randomUUID(), businessId:randomUUID(), projectId:randomUUID(), roundId:randomUUID(), version:1 };
  expect(await admitCoach(admin,admin,actor,{coach,moduleId,stepId,sessionId:randomUUID(),requestId:randomUUID(),text:'说说'})).toBeNull();
  expect(mocks.read).not.toHaveBeenCalled();
});

it('rejects forged and omitted scope, resume and disabled access before any turn', async () => {
  local();
  const sessionId = randomUUID(), requestId = randomUUID();
  const post = (id:string, body:object) => handleTurnRequest(new Request('http://localhost/api/turn', {
    method:'POST', body:JSON.stringify({sessionId,requestId,...body}),
  }), { authenticate: async () => id, rateLimited: async () => false, chat: {}, userClient: () => ({}),
    databaseHost:{declared:'local',actual:'local'} } as unknown as TurnHttpDeps);
  const body = {kind:'mentor',moduleId,stepId,text:'hello',organizeAfter:true};
  const coach = {draftId:randomUUID(),businessId:randomUUID(),projectId:randomUUID(),roundId:randomUUID(),version:0};
  expect((await post(randomUUID(),{...body,coach})).status).toBe(403);
  expect((await post(actor,body)).status).toBe(403);
  const report = { kind:'report', moduleId, projectId:coach.projectId, roundId:coach.roundId, acceptedCredits:100 };
  expect((await post(actor,report)).status).toBe(403);
  expect((await post(randomUUID(),{...report,coach})).status).toBe(403);
  expect((await post(actor,{...body,coach:{...coach,phase:'strategy'}})).status).toBe(400);
  expect((await post(actor,{kind:'resume',resumeOf:1})).status).toBe(403);
  mocks.setting.mockResolvedValue({data:{value:{enabled:false,actor,moduleId}}});
  expect((await post(actor,{...body,coach})).status).toBe(403);
  expect(mocks.catalog).not.toHaveBeenCalled();
});

it('workspace options replace only the platform question and saved answers win over the organizer', () => {
  const host = captureHostContext([{id:stepId,title:'了解你'}],{[stepId]:{schema,
    values:{assets:{value:'杭州烘焙店',status:'provisional'}}}},stepId,false);
  const pick = { host, history:[], roundId:'r', locale:'zh-Hans' as const, firstOpening:false, summary:false, mode:'mentor', words:'杭州' };
  expect(fixedQuestionFor(pick)?.options).toContain('小红书');
  const chosen = fixedQuestionFor({...pick,workspace:true})!;
  expect(chosen.options).toEqual(['Instagram','TikTok','YouTube','X']);
  const card = fixedQuestionCard(chosen,'先选平台');
  expect(card.descriptions).toBeUndefined();
  const history = [{ role:'assistant' as const, seq:2, contentHash:'x', content:mentorReplyBody(agentTurnBody('先选平台',card),stepId,'r') }];
  const answer = mentorAnsweredCard(history,stepId,{sourceSeq:2,optionIndex:2},1);
  expect(() => checkCoachCard(history,'r',card,{})).not.toThrow();
  expect(() => checkCoachCard(history,'other',card,{})).toThrow();
  expect(() => checkCoachCard(history,'r',card,{platforms:{value:'X'}})).toThrow();
  expect(() => checkCoachCard(history,'r',{ ...card, options:['抖音','B站'] },{})).toThrow();
  expect(answeredText('X',answer)).toBe('YouTube');
  expect(() => mentorAnsweredCard(history,stepId,{sourceSeq:1},1)).toThrow();
  expect(() => mentorAnsweredCard(history,stepId,{sourceSeq:2,optionIndex:4},1)).toThrow();
  const output = {patches:[{stepId,fieldId:'platforms',value:'X'},{stepId:'later',fieldId:'goal',value:'x'}]};
  expect(coachNotes(output,stepId,answer)).toMatchObject({patches:[{value:'YouTube'}]});
  expect(coachNotes(output,stepId)).toMatchObject({patches:[{value:'X'}]});
  const withdrawals = [{stepId,fieldId:'platforms'}];
  expect(coachNotes({...output,withdrawals},stepId)).toMatchObject({withdrawals});
  expect(coachNotes({...output,withdrawals},stepId,answer)).toMatchObject({withdrawals:[]});
  expect(coachNotes(null,stepId,answer)).toBeNull();
});

it('orders only compatible workflows by dependencies and stable field identities, never by display order', async () => {
  const {coachSteps} = await import('./coachAccess');
  const second = {id:'diagnose',dependsOn:[stepId],information:[{id:'benchmark_findings'}]};
  const third = {id:'strategy',dependsOn:['diagnose'],information:[{id:'positioning'}]};
  const flow = {id:'mentor',reportGeneration:{},steps:[third,...workflow.steps,second]};
  expect(coachSteps(flow)).toEqual([stepId,'diagnose','strategy']);
  expect(coachSteps({...flow,reportGeneration:null})).toBeNull();
  expect(coachSteps({...flow,steps:[third,...workflow.steps,{...second,dependsOn:['strategy']}]})).toBeNull();
  expect(coachSteps({...flow,steps:[...workflow.steps,second,{...third,information:[{id:'other'}]}]})).toBeNull();
});

it('binds subsequent mentor and report requests to the current draft, confirmations, session and version', async () => {
  const {admitCoachReport, currentCoach} = await import('./coachAccess');
  local();
  const admin = {} as never;
  const scope = { draftId:randomUUID(), businessId:randomUUID(), projectId:randomUUID(), roundId:randomUUID(), version:2 };
  const binding = {...scope,sessionId:randomUUID()};
  const flow = {id:'three', reportGeneration:{minQualifiedBenchmarks:4},steps:[...workflow.steps,
    {id:'d',dependsOn:[stepId],information:[{id:'benchmark_findings'}]},
    {id:'s',dependsOn:['d'],information:[{id:'positioning'}]}]};
  const registration = {...row,workflow:flow,revisionId:randomUUID(),packageHash:'a'.repeat(64),skillId:randomUUID()};
  mocks.allowed.mockResolvedValue(true);
  mocks.catalog.mockImplementation(async (_,raw) => {raw([registration]);return [registration]});
  mocks.list.mockResolvedValue([{businessId:scope.businessId,drafts:[binding]}]);
  const prepare = (count:number) => {
    const map = (read:(index:number)=>unknown) => Object.fromEntries(flow.steps.map((s,i)=>[s.id,read(i)]));
    mocks.read.mockResolvedValue({...binding,mode:'mentor',moduleId,information:map(i=>({schema:flow.steps[i]!.information})),
      stepConfirmation:map(i=>({stepConfirmed:i<count})),
      snapshot:{...registration,...scope,state:'draft',steps:map(i=>({valid:i<count,version:2}))}});
  };
  const input = { ...binding, coach:scope, moduleId, stepId:'d', text:'公开账号',requestId:randomUUID() };
  const report = (patch={}) => admitCoachReport(admin,admin,actor,{...input,...patch});
  prepare(0);
  expect(await admitCoach(admin,admin,actor,input)).toBeNull();
  prepare(1);
  const admission = await admitCoach(admin,admin,actor,input);
  expect(admission).toMatchObject({phase:'diagnosis',upstream:[stepId]});
  expect((await coachAccess(admin,admin,actor,scope))?.minimum).toBe(4);
  const ctx = {...scope,mode:'mentor',work:{steps:{[stepId]:{valid:false},d:{version:2,valid:false}}}};
  expect(currentCoach(ctx as never,'d',admission!)).toBe(false);
  expect(await report()).toBe(false);
  prepare(2);
  expect(await admitCoach(admin,admin,actor,input)).toBeNull();
  expect(await admitCoach(admin,admin,actor,{...input,stepId:'s'})).toMatchObject({phase:'strategy',upstream:[stepId,'d']});
  expect(await report()).toBe(false);
  prepare(3);
  expect(await report()).toBe(true);
  for (const patch of [{sessionId:randomUUID()},{projectId:randomUUID()},{roundId:randomUUID()},{moduleId:randomUUID()},
    {coach:undefined},{coach:{...scope,version:1}},{coach:{...scope,businessId:randomUUID()}}]) expect(await report(patch)).toBe(false);
  mocks.allowed.mockResolvedValue(false);
  expect(await report()).toBe(false);
});

it('keeps only corrections to admitted upstream steps and this step',()=>{
  const patches=['about','diagnosis','strategy'].map(stepId=>({stepId, fieldId:'resources', value:'两小时'}));
  const withdrawals=patches.map(({stepId,fieldId})=>({stepId,fieldId}));
  expect(coachNotes({patches,withdrawals},'diagnosis',undefined,['about'])).toEqual({
    patches:patches.slice(0,2), withdrawals:withdrawals.slice(0,2),
  });
});

it('resumes only the admitted coach pause with its stored scope, input and receipts', async () => {
  local();
  const sessionId = randomUUID(), requestId = randomUUID(), original = randomUUID();
  const scope = { draftId: randomUUID(), businessId: randomUUID(), projectId: randomUUID(), roundId: randomUUID(), version: 4 };
  const coach = { ...scope, stepId, moduleId };
  const body = { kind: 'resume', resumeOf: 8, sessionId, requestId, coach };
  const saved = { kind: 'mentor', text: '原始内容', moduleId, stepId, organizeAfter: true, coach: scope, requestId: original };
  const read = { kind: 'mentor', decided: false, input: saved, calls: [], limits: { model: 1, paidTools: 0, freeTools: 0, decisions: 0 } };
  mocks.allowed.mockResolvedValue(true);
  mocks.catalog.mockImplementation(async (_, raw) => {raw([row]);return [row];});
  const binding = { ...scope, sessionId };
  mocks.list.mockResolvedValue([{ businessId: scope.businessId, drafts: [binding] }]);
  const draft = { ...binding, mode:'mentor', moduleId, snapshot: { ...scope, workflow, state:'draft', steps: { [stepId]:{valid:false,version:4} } },
    information:{[stepId]:{schema}}, stepConfirmation:{[stepId]:{stepConfirmed:false}} };
  mocks.read.mockResolvedValue(draft);
  const rpc = vi.fn().mockImplementation(async (name, args) => {
    expect(name).toBe('turn_resume_read');
    return args.p_actor_id === actor && args.p_turn_id === 8 && args.p_session_id === sessionId
      ? {data:read} : {error:{message:'TURN_RESUME_DENIED'}};
  });
  const run = vi.spyOn(await import('./turn/mentor'),'runMentorTurn').mockResolvedValue(undefined);
  const post = async (changes: object, id = actor) => {
    const response = await handleTurnRequest(new Request('http://localhost/api/turn', {
      method:'POST',body:JSON.stringify({...body,...changes}),
    }), { authenticate:async()=>id,rateLimited:async()=>false,chat:{clients:{read:{rpc}}},userClient:()=>({}),
      databaseHost:{declared:'local',actual:'local'} } as unknown as TurnHttpDeps);
    await response.text();
    return response.status;
  };
  try {
    for (const k of Object.keys(coach)) expect(await post({coach:{...coach,[k]:k==='version'?5:randomUUID()}}), k).toBe(403);
    for (const changes of [{sessionId:randomUUID()},{resumeOf:9},{coach:undefined}]) expect(await post(changes)).toBe(403);
    expect(await post({},randomUUID())).toBe(403);
    for (const extra of [{text:'替换'},{continueOf:1},{answer:{}},{images:[]}]) expect(await post(extra)).toBe(400);
    for (const extra of [{coach:undefined},{coach:{...scope,version:3}},{stepId:'other'},{kind:'chat'},{organizeAfter:false},
      {researchRefreshId:randomUUID()},{continueOf:12}]) {
      rpc.mockResolvedValueOnce({data:{...read,input:{...saved,...extra}}});
      expect(await post({})).toBe(403);
    }
    rpc.mockResolvedValueOnce({data:{...read,input:{...saved,revision:{reviewVersion:1,upstream:{}}}}});
    expect(await post({})).toBe(403);
    rpc.mockResolvedValueOnce({data:{...read,input:{...saved,revision:{reviewVersion:0,upstream:{other:1}}}}});
    expect(await post({})).toBe(403);
    draft.snapshot.steps[stepId]!.version++;
    expect(await post({})).toBe(403);
    draft.snapshot.steps[stepId]!.version--;
    expect(run).not.toHaveBeenCalled();
    expect(await post({})).toBe(200);
    expect(run).toHaveBeenCalledExactlyOnceWith(expect.anything(),expect.objectContaining({
      coach:{...scope,revision:{reviewVersion:0,upstream:{}}},actorId:actor,sessionId,requestId,stepId,moduleId,text:saved.text,organizeAfter:true,resume:{of:8,read,originalId:original},
    }),expect.any(Function));
  } finally { run.mockRestore(); }
});
