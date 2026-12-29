/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { selectionService, selectionInput, previewInput } from './selection';
const mock = vi.hoisted(()=>({gate:vi.fn(),member:vi.fn(),access:vi.fn()}));
vi.mock('../firstLoopAccess',()=>({workVersionsOn:mock.gate}));
vi.mock('../growth/admission',()=>({requireGrowthMember:mock.member}));
vi.mock('../workspaceV3/access',()=>({readWorkspaceV3Access:mock.access}));
const rpc = vi.fn();
const a = randomUUID();
const api = selectionService({rpc} as unknown as SupabaseClient,a);
const item = {documentId:randomUUID(),contentVersion:1,accessRevision:'3'};
const selection = {businessId:randomUUID(),chosen:[item]};
const command = {...selection,requestId:randomUUID(),kind:'generate' as const,revision:2};
beforeEach(()=>{
  vi.resetAllMocks();
  mock.gate.mockReturnValue(true);
  mock.access.mockResolvedValue({enabled:true});
  rpc.mockResolvedValue({data:{saved:true}});
});
it('defaults to the legacy view outside the local gate and denies mutations',async ()=>{
  mock.gate.mockReturnValue(false);
  expect(await api.read()).toEqual({active:false});
  await expect(api.apply(command)).rejects.toThrow('VOICE_OFF');
  mock.gate.mockReturnValue(true);
  mock.access.mockResolvedValue({enabled:false});
  await expect(api.preview(selection)).rejects.toThrow('VOICE_OFF');
  expect(rpc).not.toHaveBeenCalled();
});
it('rejects actor or session injection, duplicate samples and absent version',()=>{
  expect(selectionInput.safeParse({...command,a}).success).toBe(false);
  expect(previewInput.safeParse({...selection,sid:randomUUID()}).success).toBe(false);
  expect(previewInput.safeParse({...selection,chosen:[item,item]}).success).toBe(false);
  expect(previewInput.safeParse({...selection,chosen:[{...item,accessRevision:undefined}]}).success).toBe(false);
});
it('exposes preview metadata only and forwards exact choices under the authenticated actor',async ()=>{
  const material = {documentId:item.documentId,filename:'a',truncated:false};
  rpc.mockResolvedValueOnce({data:{material:[{...material,text:'private'}],shared:true,targets:{},replaces:false,skipped:[]}});
  expect((await api.preview(selection)).material).toEqual([material]);
  expect(rpc).toHaveBeenCalledWith('voice_selection_workspace',{a,p:selection});
  await api.apply(command);
  expect(rpc).toHaveBeenCalledWith('voice_selection_apply',{a,p:command});
  await api.lookup(command);
  expect(rpc).toHaveBeenCalledWith('voice_selection_workspace',{a,p:command});
});
it('denies generation on membership failure but allows checking, disabling and deleting',async ()=>{
  mock.member.mockRejectedValue(new Error('secret'));
  await expect(api.apply(command)).rejects.toThrow('VOICE_UNAVAILABLE');
  await api.apply({kind:'enable',requestId:randomUUID(),revision:2,enabled:false});
  await api.apply({kind:'delete',requestId:randomUUID(),revision:2,id:randomUUID()});
  await api.lookup(command);
  expect(rpc).toHaveBeenCalledTimes(3);
});
it('rejects invalid state and preserves only known error codes',async ()=>{
  await expect(api.read()).rejects.toThrow('VOICE_UNAVAILABLE');
  rpc.mockResolvedValueOnce({error:{message:'VOICE_STALE'}});
  await expect(api.apply(command)).rejects.toThrow('VOICE_STALE');
  rpc.mockResolvedValueOnce({error:{message:'db detail'}});
  await expect(api.apply(command)).rejects.toThrow('VOICE_UNAVAILABLE');
});

it.each([null,false,true])('first preview normalizes only null replaces (%s)', async replaces=>{
  rpc.mockResolvedValueOnce({data:{material:[{documentId:item.documentId,filename:'甲',truncated:false}],
    shared:true,targets:{},replaces,skipped:[]}});
  const plan = await api.preview(selection);
  expect(plan.replaces).toBe(replaces===true);
});
