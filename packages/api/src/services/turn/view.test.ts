/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import type { TurnClients } from './db';
import { handleTurnView, type TurnViewDeps } from './view';

const SESSION = '00000000-0000-4000-8000-000000000001';
const get = (query: string) => new Request('https://app.test/api/turn' + query);
const view = { activeTurn: { turnId: 7, kind: 'mentor', state: 'running', pauseReason: null, openedAt: 't', updatedAt: 't' }, lastTurn: null,
  messages: [], calls: [] };
const deps = (rpc: (...args: never[]) => Promise<unknown> = async () => ({ data: view, error: null }),
  over: Partial<TurnViewDeps> = {}): TurnViewDeps => ({
  authenticate: async () => 'actor-1', databaseHost: { declared: 'db.test', actual: 'db.test' },
  clients: { read: { rpc }, write: { rpc: vi.fn() } } as unknown as TurnClients, ...over });

describe('GET /api/turn: the refresh-recovery read (V2-5b, #595)', () => {
  it('resolves only the authenticated coach session last closed mentor request',async()=>{
    const lastTurn={kind:'mentor',turnId:8,closeKind:'failed',failureCode:'coach_step_changed',settlement:'done',chargedCredits:0,closedAt:'t'};
    const closed = {...lastTurn, failureCode:'coach_step_changed:'+SESSION};
    const rpc=vi.fn(async ()=>({data:{...view,activeTurn:null,lastTurn:closed},error:null}));
    const normal=await handleTurnView(get('?sessionId='+SESSION),deps(rpc));
    expect((await normal.json()).lastTurn).toEqual(lastTurn);
    expect(rpc).toHaveBeenCalledTimes(2);
    const coach=await handleTurnView(get('?coach=1&sessionId='+SESSION),deps(rpc));
    expect((await coach.json()).lastTurn).toEqual({...lastTurn,rootRequestId:SESSION});
    expect(rpc).toHaveBeenCalledTimes(4);
  });
  it('keeps an older exact closure separate from current activity and refuses missing coach access', async () => {
    const scope = { businessId:SESSION, draftId:SESSION, projectId:SESSION, roundId:SESSION,
      moduleId:SESSION, stepId:'step-1', version:2, knownTurnId:3 };
    const query = '?coach=1&sessionId='+SESSION+'&match='+encodeURIComponent(JSON.stringify({ ...scope, rootRequestId:SESSION }));
    const matchedClose = { rootRequestId:SESSION, turnId:5, closeKind:'failed', delivered:false, failureCode:'coach_step_changed' };
    const rpc = vi.fn(async (name:string) => ({ data:name==='session_view_allowed' ? true : { ...view, matchedClose }, error:null }));
    const blocked=await handleTurnView(get(query),deps(rpc));
    expect(blocked.status).toBe(403);
    const allowed=await handleTurnView(get(query),deps(rpc,{ authorizeCoach:async()=>true }));
    expect(allowed.status).toBe(200);
    expect(rpc).toHaveBeenLastCalledWith('turn_coach_session_view',{ p_actor_id:'actor-1',p_session_id:SESSION,
      p_after_seq:0,p_root_request_id:SESSION,p_coach_scope:scope });
    expect(await allowed.json()).toEqual({ ...view, matchedClose });
    expect((await handleTurnView(get(query.replace('coach=1&','')),deps(rpc))).status).toBe(400);
  });
  it('derives the opening identity only for the verified draft, round and step', async () => {
    const { openingRequestId } = await import('../../shared/opcQuestions');
    const scope = { businessId:SESSION, draftId:SESSION, projectId:SESSION, roundId:SESSION,
      moduleId:SESSION, stepId:'step-1', version:2, knownTurnId:3 };
    const rootRequestId = openingRequestId(SESSION,SESSION,scope.stepId,'coach');
    const rpc = vi.fn(async (name:string) => ({ data:name==='session_view_allowed' ? true : { ...view, matchedClose:null }, error:null }));
    const read = (patch:object) => handleTurnView(get('?coach=1&sessionId='+SESSION+'&match='+
      encodeURIComponent(JSON.stringify({ ...scope, rootRequestId, ...patch }))),deps(rpc,{authorizeCoach:async()=>true}));
    expect((await read({})).status).toBe(200);
    expect(rpc).toHaveBeenLastCalledWith('turn_coach_session_view',expect.objectContaining({p_coach_scope:{...scope,openingId:rootRequestId}}));
    for(const patch of [{stepId:'step-2'},{roundId:rootRequestId},{draftId:rootRequestId},{rootRequestId:SESSION},{confirmationId:SESSION}]) {
      expect((await read(patch)).status).toBe(200);
      expect(rpc).toHaveBeenLastCalledWith('turn_coach_session_view',expect.objectContaining({p_coach_scope:expect.not.objectContaining({openingId:expect.anything()})}));
    }
    expect((await read({rootRequestId:SESSION,openingId:SESSION})).status).toBe(400);
  });
  it('reads the running turn on the read client for the signed-in account', async () => {
    const rpc = vi.fn(async () => ({ data: view, error: null }));
    const res = await handleTurnView(get(`?sessionId=${SESSION}&afterSeq=4`), deps(rpc));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(view);
    expect(rpc).toHaveBeenCalledWith('turn_session_view', { p_actor_id: 'actor-1', p_session_id: SESSION, p_after_seq: 4 });
  });

  it('keeps the request id of each message: the topic page\'s handle of a reply (V2-10b)', async () => {
    const requestId = '00000000-0000-4000-8000-000000000002';
    const message = { seq: 1, role: 'assistant', turnId: 7, content: 'text', requestId };
    const res = await handleTurnView(get('?sessionId=' + SESSION), deps(async () => ({ data: { ...view, messages: [message] }, error: null })));
    expect((await res.json()).messages).toEqual([message]);
  });

  it('BILL-ACTUAL: keeps which reply was cut where the balance ran out, so a reload still offers to continue it', async () => {
    const cut = { seq: 2, role: 'assistant', turnId: 8, content: 'half', balanceCut: true };
    const asked = { seq: 1, role: 'user', turnId: 8, content: 'hi', balanceCut: null };
    const res = await handleTurnView(get('?sessionId=' + SESSION), deps(async () => ({ data: { ...view, messages: [asked, cut] }, error: null })));
    expect((await res.json()).messages.map((m: { balanceCut: unknown }) => m.balanceCut)).toEqual([null, true]);
  });

  it('carries the steps a reply showed (TURN-STEPS); a reply without them, or steps of another shape, show none', async () => {
    const steps = [{ id: '1', tool: 'load_skill', state: 'done', label: '分镜' }, { id: '2', tool: 'research', state: 'done', count: 6 },
      { id: '3', tool: 'coach_review', state: 'skipped', reason: 'no_brand' }];
    const message = { seq: 2, role: 'assistant', turnId: 7, content: 'text', steps };
    const ok = await handleTurnView(get('?sessionId=' + SESSION), deps(async () => ({ data: { ...view, messages: [message, { ...message, seq: 3, steps: null }] }, error: null })));
    expect((await ok.json()).messages.map((m: { steps: unknown }) => m.steps)).toEqual([steps, null]);
    // "running" is never kept, and no free text rides along: steps of another shape are left out, the conversation still reads.
    for (const bad of [[{ id: '1', tool: 'research', state: 'running' }], [{ id: '1', tool: 'web_search', state: 'done', detail: 'words' }]]) {
      const res = await handleTurnView(get('?sessionId=' + SESSION), deps(async () => ({ data: { ...view, messages: [{ ...message, steps: bad }] }, error: null })));
      expect(res.status).toBe(200);
      expect((await res.json()).messages[0].steps).toBeNull();
    }
  });

  it('refuses a bad request, the wrong database, no account; a denial and an outage are fixed codes', async () => {
    const status = async (query: string, d: TurnViewDeps) => { const r = await handleTurnView(get(query), d); return [r.status, (await r.json()).error]; };
    expect(await status('?sessionId=nope', deps())).toEqual([400, 'TURN_REQUEST_INVALID']);
    expect(await status(`?sessionId=${SESSION}`, deps(undefined, { databaseHost: { declared: 'x', actual: 'y' } }))).toEqual([503, 'TURN_DATABASE_MISMATCH']);
    expect(await status(`?sessionId=${SESSION}`, deps(undefined, { authenticate: async () => null }))).toEqual([401, 'TURN_UNAUTHENTICATED']);
    expect(await status(`?sessionId=${SESSION}`, deps(vi.fn(async () => ({ data: null, error: { message: 'TURN_SESSION_DENIED' } })))))
      .toEqual([403, 'TURN_SESSION_DENIED']);
    expect(await status(`?sessionId=${SESSION}`, deps(vi.fn(async () => ({ data: null, error: { message: 'TURN_ACCOUNT_DENIED' } })))))
      .toEqual([403, 'TURN_ACCOUNT_DENIED']);
    expect(await status(`?sessionId=${SESSION}`, deps(vi.fn(async () => ({ data: null, error: { message: 'connection reset' } })))))
      .toEqual([503, 'TURN_VIEW_UNAVAILABLE']);
  });
});

describe('handleTurnView scope (V2-5d)', () => {
  it('checks the scope first and refuses without reading the conversation', async () => {
    const rpc = vi.fn(async (name: string) => ({ data: name === 'session_view_allowed' ? false : view, error: null }));
    const res = await handleTurnView(get(`?sessionId=${SESSION}`), deps(rpc as never));
    expect(res.status).toBe(403);
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});

it('returns only the visible coach pause preview and binding, never stored prompts or receipts', async () => {
  const activeTurn = { ...view.activeTurn, state: 'paused', pauseReason: 'waiting_credits' };
  const input = { kind:'mentor', stepId:'about', requestId:SESSION, coach:{version:3}, preview:'已显示', notes:true, text:'hidden',
    research:{operations:[{result:'private'}]} };
  const rpc = vi.fn(async (name: string) => ({data:name==='turn_resume_read'
    ? {input,calls:[{body:'secret'}]} : {...view,activeTurn},error:null}));
  const res = await handleTurnView(get('?sessionId='+SESSION+'&coach=1'),deps(rpc as never));
  expect(await res.json()).toEqual({...view,activeTurn:{...activeTurn,coachPause:{stepId:'about',requestId:SESSION,version:3,preview:'已显示',notes:true}}});
  rpc.mockClear();
  expect(await (await handleTurnView(get('?sessionId='+SESSION),deps(rpc as never))).json()).toEqual({...view,activeTurn});
  expect(rpc).toHaveBeenCalledTimes(2);
});

it('refuses a goal view with the purpose omitted, another brand, another platform, or the switch off', async () => {
  const goal = { businessId: SESSION, view: 'youtube' };
  const access = deps(async () => ({ data: { ...view, goal }, error: null }));
  for (const scope of [null, { ...goal, businessId: '00000000-0000-4000-8000-000000000002' }, { ...goal, view: 'all' }, goal]) {
    const query = '?sessionId=' + SESSION + (scope ? '&goal=' + encodeURIComponent(JSON.stringify(scope)) : '');
    const response = await handleTurnView(get(query), access);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'TURN_SESSION_DENIED' });
  }
});
