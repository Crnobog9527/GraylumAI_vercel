/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { TRPCError } from '@trpc/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { workVersionsOn } from '../firstLoopAccess';
import { readWorkspaceV3Access } from '../workspaceV3/access';
import { requireGrowthMember } from '../growth/admission';
import { GrowthRefused } from '../growth/store';
import { voiceRpc } from './state';
import { voiceProfile } from './profile';

const id = z.string().uuid();
const revision = z.int().positive();
const filename = z.string().nullable().transform(name => name || '未命名文章');
const chosen = z.array(z.strictObject({documentId:id, contentVersion:revision,
  accessRevision:z.string().regex(/^[1-9][0-9]{0,18}$/)})).min(1).max(20)
  .refine(rows => new Set(rows.map(row => row.documentId)).size === rows.length);
export const previewInput = z.strictObject({businessId:id, chosen});
const request = {requestId:id, revision};
export const selectionInput = z.union([
  z.strictObject({kind:z.literal('start'), requestId:id}),
  previewInput.extend({...request,kind:z.literal('generate')}),
  z.strictObject({...request,kind:z.enum(['adopt','restore','edit']),id,profile:voiceProfile}),
  z.strictObject({...request,kind:z.enum(['discard','delete']),id}),
  z.strictObject({...request,kind:z.literal('enable'),enabled:z.boolean()}),
]);
const grant = {shared:z.boolean(),targets:z.record(id,z.string())};
const source = {documentId:id,filename};
// No voice_profiles row yet means the user has no current profile to replace.
const preview = z.object({...grant,replaces:z.boolean().nullable().transform(value=>value ?? false),
  material:z.array(z.object({...source,truncated:z.boolean()})),
  skipped:z.array(z.object({...source,reason:z.enum(['limit','empty'])})),
});
const hidden = z.object({id,version:revision});
const version = hidden.extend({...grant,mode:z.enum(['selected','legacy']), businessId:id.nullable(),
  status:z.enum(['generating','draft','confirmed','superseded','stale','failed']),
  profile:voiceProfile.nullable(),failure:z.string().nullable(),createdAt:z.string(),confirmedAt:z.string().nullable(),
  sources:z.array(z.object(source))});
const workspace = z.object({revision,enabled:z.boolean(),needsUpdate:z.boolean(),
  brands:z.array(z.object({id,name:z.string(),accounts:z.record(id,z.string())})),
  documents:z.array(z.object({...grant,id,filename,contentVersion:revision,businessId:id,accessRevision:z.string()})),
  confirmed:version.nullable(),latest:version.nullable(),history:z.array(version),
  archived:z.array(hidden),revoked:z.array(hidden),
}).nullable();
const receipt = z.strictObject({saved:z.literal(true)});

export function selectionService(db:SupabaseClient,a:string) {
  async function enabled() {
    return workVersionsOn() && (await readWorkspaceV3Access(db,a)).enabled;
  }
  async function call<T>(p:object,schema:z.ZodType<T>,write=false) {
    try {
      const raw = await voiceRpc<unknown>(db,write ? 'voice_selection_apply' : 'voice_selection_workspace',{a,p});
      return schema.parse(raw);
    } catch (e) {
      const code = e instanceof Error && /^VOICE_[A-Z_]+$/.test(e.message) ? e.message : 'VOICE_UNAVAILABLE';
      throw new TRPCError({code:code==='VOICE_UNAVAILABLE' ? 'INTERNAL_SERVER_ERROR':'CONFLICT',message:code});
    }
  }
  async function guard(member:boolean) {
    if (!await enabled()) throw new TRPCError({code:'FORBIDDEN',message:'VOICE_OFF'});
    if (member) {
      try { await requireGrowthMember(db,a); }
      catch (e) {
        throw new TRPCError({code:'FORBIDDEN',message:e instanceof GrowthRefused ? e.code : 'VOICE_UNAVAILABLE'});
      }
    }
  }
  return {
    read: async () => await enabled() ? {active:true as const,state:await call({},workspace)} : {active:false as const},
    preview: async (input:z.infer<typeof previewInput>) => {
      await guard(true);
      return call(input,preview);
    },
    lookup: async (input:z.infer<typeof selectionInput>) => {
      await guard(false);
      return call(input,receipt.nullable());
    },
    apply: async (input:z.infer<typeof selectionInput>) => {
      await guard(!['delete','discard','start'].includes(input.kind) && !(input.kind==='enable' && !input.enabled));
      return call(input,receipt,true);
    },
  };
}
