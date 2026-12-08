/*
 * Copyright (c) 2026 Grayscale Luminary LLC.
 * All rights reserved.
 * This code is proprietary and confidential.
 */

import { MODULE_MODEL_NOT_ADMITTED, MODULE_MODEL_OVER_STOP_LOSS } from '../services/turn/admission/moduleModelAdmission';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { adminProcedure, router } from '../trpc';
import { packagePublicationInput, publishSkillPackage } from '../services/skills/publication';
import { moduleSkillInput, saveModuleSkill, type ModuleSkillInput } from '../services/skills/modulePublication';

const skillColumns = 'id, skill_key, draft_content, status, published_version, published_content_hash, published_at';
const moduleColumns = 'id, title, description, skill_id, active, category, platform';
const idInput = z.object({ id: z.string().uuid() }).strict();
export const MODULE_BINDINGS_LIMIT = 500;
const pagination = z.object({ offset: z.number().int().min(0).default(0) }).strict().optional();

export interface AdminSkill {
  id: string;
  skill_key: string;
  draft_content: string;
  status: 'draft' | 'published' | 'archived';
  published_version: number;
  published_content_hash: string | null;
  published_at: string | null;
}
export interface AdminSkillModule {
  id: string;
  title: string;
  description: string | null;
  skill_id: string | null;
  active: boolean;
  category: string;
  platform: string;
}

function assertResult(error: unknown, data: unknown, message: string): asserts data {
  if (error || !data) throw new TRPCError({ code: 'BAD_REQUEST', message });
}

export const skillsRouter = router({
  saveModule: adminProcedure.input(moduleSkillInput).mutation(async ({ ctx, input }) => {
    try { return await saveModuleSkill(ctx.supabase, ctx.profileId, input); }
    catch (cause) {
      if (cause instanceof Error && cause.message === 'SOCIAL_MEDIA_FLAG_POSITIONING_SKILL')
        throw new TRPCError({ code: 'BAD_REQUEST', message: '这个模块勾选了“与社交媒体相关”，不能发布成定位 Skill。请先在下方取消勾选并保存，再发布。' });
      if (cause instanceof Error && cause.message === 'MODULE_MODEL_NOT_ADMITTED')
        throw new TRPCError({ code: 'BAD_REQUEST', message: MODULE_MODEL_NOT_ADMITTED });
      if (cause instanceof Error && cause.message === 'MODULE_MODEL_OVER_STOP_LOSS')
        throw new TRPCError({ code: 'BAD_REQUEST', message: MODULE_MODEL_OVER_STOP_LOSS });
      if (cause instanceof Error && cause.message === 'SOCIAL_MEDIA_FLAG_REQUIRED')
        throw new TRPCError({ code: 'BAD_REQUEST', message: '新建 Skill 时请先选择它是否“与社交媒体相关”。' });
      if (cause instanceof Error && cause.message === 'SOCIAL_MEDIA_FLAG_NEW_MODULE_INCOMPLETE')
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Skill 已发布但暂未启用：“与社交媒体相关”没有保存成功。请关闭后重新打开这个模块，勾选并保存后再启用。' });
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Skill 发布未完成。请检查文件格式、步骤资料和模型；若模块已被修改，请关闭后重新打开。' });
    }
  }),
  readModule: adminProcedure.input(idInput).query(async ({ ctx, input }) => {
    const { data, error } = await ctx.supabase.rpc('admin_read_skill_module', { p_actor_id: ctx.profileId, p_module_id: input.id });
    if (error) throw new TRPCError({ code: 'BAD_REQUEST', message: '读取 Skill 配置失败，请刷新后重试。' });
    return data as null | { skillId: string; expectedVersion: number; directoryName: string;
      files: { path: string; base64: string }[]; workflow: { kind: 'document' | 'social'; planResources?: string[]; reportGeneration?: ModuleSkillInput['reportGeneration']; steps: { title: string; resources: string[]; information?: {id:string;title:string;required:boolean;profileKey?:string;elicitation?:'user_fact'|'agent_proposal'}[] }[] } };
  }),
  publishPackage: adminProcedure.input(packagePublicationInput).mutation(async ({ ctx, input }) => {
    try { return await publishSkillPackage(ctx.supabase, ctx.profileId, input); }
    catch { throw new TRPCError({ code: 'BAD_REQUEST', message: '完整包发布失败，请刷新版本并检查文件与资源计划' }); }
  }),
  revokeRevision: adminProcedure.input(z.object({ revisionId: z.string().uuid() }).strict()).mutation(async ({ ctx, input }) => {
    const { error } = await ctx.supabase.rpc('revoke_skill_revision', { p_revision_id: input.revisionId, p_actor_id: ctx.profileId });
    if (error) throw new TRPCError({ code: 'BAD_REQUEST', message: '撤销失败' });
    return { success: true };
  }),
  list: adminProcedure.input(pagination).query(async ({ ctx, input }) => {
    const offset = input?.offset ?? 0;
    const { data, error, count } = await ctx.supabase.from('skills')
      .select(skillColumns, { count: 'exact' }).order('skill_key').range(offset, offset + 49);
    assertResult(error, data, '读取 Skill 列表失败');
    return { skills: data as AdminSkill[], total: count ?? 0 };
  }),
  archive: adminProcedure.input(idInput).mutation(async ({ ctx, input }) => {
    const { data, error } = await ctx.supabase.from('skills').update({
      status: 'archived', archived_by: ctx.profileId,
      archived_at: new Date().toISOString(), updated_by: ctx.profileId,
    }).eq('id', input.id).select(skillColumns).single();
    assertResult(error, data, '归档失败');
    return data as AdminSkill;
  }),
  /**
   * Which module uses which Skill, for every module at once. The modules page shows one category and one page at a time, but
   * archiving a Skill stops every module bound to it, so what it affects is read here and not from that page.
   */
  moduleBindings: adminProcedure.query(async ({ ctx }) => {
    const { data, error, count } = await ctx.supabase.from('modules')
      .select('id, title, skill_id, active', { count: 'exact' }).order('created_at', { ascending: false }).limit(MODULE_BINDINGS_LIMIT);
    assertResult(error, data, '读取模块绑定失败');
    const modules = data as Array<{ id: string; title: string; skill_id: string | null; active: boolean }>;
    // `complete` is false when there are more modules than one read returns: the caller must not present the list as whole.
    return { modules, complete: (count ?? modules.length) <= modules.length };
  }),
  bindModule: adminProcedure.input(idInput.extend({ skillId: z.string().uuid().nullable() }))
    .mutation(async ({ ctx, input }) => {
      if (input.skillId) {
        const result = await ctx.supabase.from('skills').select('id, status').eq('id', input.skillId).single();
        assertResult(result.error, result.data, '绑定的 Skill 不存在');
        // A module is only ever pointed at a Skill that can run: not a draft, not an archived one.
        if (result.data.status !== 'published') throw new TRPCError({ code: 'BAD_REQUEST', message: '只能绑定已发布的 Skill' });
      }
      // Rebinding requires a disabled module; CAS also closes concurrent enable.
      const { data, error } = await ctx.supabase.from('modules').update({ skill_id: input.skillId })
        .eq('id', input.id).eq('active', false).select(moduleColumns).single();
      assertResult(error, data, '绑定失败，请先停用模块再绑定');
      return data as AdminSkillModule;
    }),
});
