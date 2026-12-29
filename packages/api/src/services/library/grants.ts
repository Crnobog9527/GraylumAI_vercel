/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { GROWTH_ERRORS } from '../../shared/growth/contract';
import { canvasResults } from '../../shared/growth/workCanvas';
import { grantPage, type MediaEdit, type ScopeEdit } from '../../shared/libraryGrants';
import { requireGrowthMember } from '../growth/admission';
import { GrowthRefused } from '../growth/store';
import { readWorkspaceV3Access } from '../workspaceV3/access';
import { workVersionsOn } from '../firstLoopAccess';

export async function grantsOn(db: SupabaseClient, actor: string) {
  return workVersionsOn() && (await readWorkspaceV3Access(db, actor)).enabled;
}

const revision = z.strictObject({ revision:z.int().positive() });
const receipt = z.union([revision, canvasResults.save]).nullable();

export function grants(db: SupabaseClient, actor: string) {
  async function call<T>(name: string, args: object, schema: z.ZodType<T>, member = false) {
    if (!await grantsOn(db, actor)) throw new TRPCError({ code:'FORBIDDEN', message:'GROWTH_OFF' });
    if (member) {
      try { await requireGrowthMember(db, actor); }
      catch (e) {
        if (e instanceof GrowthRefused) throw new TRPCError({ code:'FORBIDDEN', message:e.code });
        throw new TRPCError({ code:'INTERNAL_SERVER_ERROR', message:'GROWTH_UNAVAILABLE' });
      }
    }
    const {data,error} = await db.rpc(name, { a:actor, ...args });
    if (error) {
      const message = GROWTH_ERRORS.find(c => c === error.message);
      throw new TRPCError({ code:message ? 'CONFLICT' : 'INTERNAL_SERVER_ERROR', message:message ?? 'GROWTH_UNAVAILABLE' });
    }
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw new TRPCError({code:'INTERNAL_SERVER_ERROR',message:'GROWTH_UNAVAILABLE'});
    return parsed.data;
  }
  return {
    list: (p: object) => call('library_grant_page', {p}, grantPage),
    lookup: (req: string) => call('library_grant_receipt', {req}, receipt),
    edit: (input: ScopeEdit) => call('library_grant_write', {p:{...input,kind:'scope'}}, revision, input.mode !== 'detach'),
    save: ({command,claims}: MediaEdit) => {
      if (command.op !== 'save') throw new TRPCError({code:'BAD_REQUEST',message:'GROWTH_INPUT_INVALID'});
      const { op, ...payload } = command;
      return call('library_grant_write', {p:{...payload,claims,kind:'media'}}, canvasResults[op], true);
    },
  };
}
