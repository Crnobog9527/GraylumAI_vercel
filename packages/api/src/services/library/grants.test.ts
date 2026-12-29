/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { grantList, scopeEdit, mediaEdit } from '../../shared/libraryGrants';
import { grants } from './grants';

const mock = vi.hoisted(() => ({ enabled:vi.fn(), access:vi.fn(), member:vi.fn() }));
vi.mock('../firstLoopAccess', () => ({workVersionsOn:mock.enabled}));
vi.mock('../workspaceV3/access', () => ({readWorkspaceV3Access:mock.access}));
vi.mock('../growth/admission', () => ({requireGrowthMember:mock.member}));
const rpc = vi.fn();
const a = randomUUID();
const edit = scopeEdit.parse({ id:randomUUID(), businessId:randomUUID(), requestId:randomUUID(), mode:'private',
  targets:{}, version:1, revision:0 });
const api = grants({rpc} as unknown as SupabaseClient,a);
beforeEach(() => {
  vi.resetAllMocks();
  mock.enabled.mockReturnValue(true);
  mock.access.mockResolvedValue({enabled:true});
  rpc.mockResolvedValue({data:{revision:1}});
});
it('denies disabled and unlisted readers before any RPC',async () => {
  mock.enabled.mockReturnValueOnce(false);
  await expect(api.list({})).rejects.toThrow('GROWTH_OFF');
  mock.access.mockResolvedValue({enabled:false});
  await expect(api.lookup(edit.requestId)).rejects.toThrow('GROWTH_OFF');
  expect(rpc).not.toHaveBeenCalled();
});
it('validates the actor boundary, target set, and explicit media confirmation',() => {
  expect(grantList.safeParse({actorId:a}).success).toBe(false);
  expect(scopeEdit.safeParse({...edit,a}).success).toBe(false);
  expect(scopeEdit.safeParse({...edit,mode:'targets'}).success).toBe(false);
  expect(mediaEdit.safeParse({command:{op:'save'},claims:[],confirmed:false}).success).toBe(false);
});
it('uses only the authenticated actor and the exact request for lookup and changes',async () => {
  expect(await api.edit(edit)).toEqual({revision:1});
  expect(rpc).toHaveBeenCalledWith('library_grant_write',{a,p:{...edit,kind:'scope'}});
  await api.lookup(edit.requestId);
  expect(rpc).toHaveBeenCalledWith('library_grant_receipt',{a,req:edit.requestId});
});
it('membership required for assignment but not withdrawal or receipts',async () => {
  mock.member.mockRejectedValue(new Error('raw diagnostic'));
  await expect(api.edit(edit)).rejects.toThrow('GROWTH_UNAVAILABLE');
  expect(rpc).not.toHaveBeenCalled();
  await api.edit({...edit,mode:'detach'});
  await api.lookup(edit.requestId);
  expect(mock.member).toHaveBeenCalledTimes(1);
});
it('does not pass through unexpected fields or database messages',async () => {
  rpc.mockResolvedValueOnce({data:{items:[],brands:[],more:false,storage:'secret'}});
  await expect(api.list({})).rejects.toThrow('GROWTH_UNAVAILABLE');
  rpc.mockResolvedValueOnce({error:{message:'secret'}});
  await expect(api.edit(edit)).rejects.toThrow('GROWTH_UNAVAILABLE');
});

it.each([['REPORT_MEMBERSHIP_REQUIRED','GROWTH_MEMBERSHIP_REQUIRED'],['OPC_VERSION_CONFLICT','GROWTH_VERSION_CONFLICT'],
  ['PUBLISH_MONITOR_ACCOUNT_CLOSED','GROWTH_OFF']])('reports definite refusals without ambiguous retry (%s)',async (message,expected)=>{
  rpc.mockResolvedValueOnce({error:{message}});
  await expect(api.edit(edit)).rejects.toThrow(expected);
});
