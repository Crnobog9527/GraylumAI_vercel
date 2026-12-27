import { simulationModule } from '../services/firstLoopAccess';
import { router, publicProcedure, protectedProcedure } from '../trpc';
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { logger } from '../lib/logger';

const MODULE_USAGE_MAX_ATTEMPTS = 3;

function moduleUsageError(error: { code?: string }) {
  logger.error('api', 'module_usage_increment_failed', { code: error.code ?? null });
  return new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: '暂时无法记录使用次数' });
}

export const PUBLIC_MODULE_SELECT = [
  'id',
  'title',
  'description',
  'full_description',
  'icon',
  'category',
  'platform',
  'features',
  'examples',
  'preparation_questions',
  'usage_count',
  'credits_multiplier',
  'sort_order',
  'is_featured',
  'active',
  'created_at',
  'updated_at',
  'image_url',
  'badge_type',
  'badge_text',
  'credits_display',
  'link_url',
  'link_module_id',
  'required_member_level',
].join(',');

export type PublicModule = {
  id: any;
  title: any;
  description: any;
  full_description: any;
  icon: any;
  category: any;
  platform: any;
  features: any;
  examples: any;
  preparation_questions: any;
  usage_count: any;
  credits_multiplier: any;
  sort_order: any;
  is_featured: boolean;
  active: boolean;
  created_at: any;
  updated_at: any;
  image_url?: any;
  badge_type?: any;
  badge_text?: any;
  credits_display?: any;
  link_url?: any;
  link_module_id?: any;
  /** 'pro' (Pro and Gold) or 'gold': the lowest level that may use the module; null for everyone. */
  required_member_level?: 'pro' | 'gold' | null;
};

export function toPublicModule(module: any): PublicModule {
  return {
    id: module.id,
    title: module.title,
    description: module.description,
    full_description: module.full_description,
    icon: module.icon,
    category: module.category,
    platform: module.platform,
    features: module.features,
    examples: module.examples,
    preparation_questions: module.preparation_questions,
    usage_count: module.usage_count,
    credits_multiplier: module.credits_multiplier,
    sort_order: module.sort_order,
    is_featured: module.is_featured,
    active: module.active,
    created_at: module.created_at,
    updated_at: module.updated_at,
    image_url: module.image_url,
    badge_type: module.badge_type,
    badge_text: module.badge_text,
    credits_display: module.credits_display,
    link_url: module.link_url,
    link_module_id: module.link_module_id,
    required_member_level: module.required_member_level ?? null,
  };
}

export function getPublicReadClient(ctx: {
  supabase: SupabaseClient<any, 'public', any>;
  supabasePublic: SupabaseClient<any, 'public', any>;
  supabaseAdmin: SupabaseClient<any, 'public', any>;
  hasSupabaseAdminPrivileges: boolean;
}) {
  return ctx.supabasePublic ?? ctx.supabase;
}

export const modulesRouter = router({
  /**
   * Get all active modules (public endpoint)
   */
  getModules: publicProcedure
    .input(z.object({
      category: z.string().optional(),
      limit: z.number().min(1).max(100).default(50),
      offset: z.number().min(0).default(0),
      sortBy: z.enum(['newest', 'popular']).default('newest'),
    }).optional())
    .query(async ({ ctx, input }) => {
      const { category, limit = 50, offset = 0, sortBy = 'newest' } = input ?? {};
      const readClient = getPublicReadClient(ctx);

      let query = readClient
        .from('modules')
        .select(PUBLIC_MODULE_SELECT, { count: 'exact' })
        .eq('active', true).neq('id', simulationModule);

      // Apply category filter
      if (category && category !== 'all') {
        if (category === 'other') {
          query = query.eq('category', 'other');
        } else {
          query = query.eq('category', category);
        }
      }

      // Apply sorting
      if (sortBy === 'popular') {
        query = query
          .order('usage_count', { ascending: false })
          .order('sort_order', { ascending: false })
          .order('created_at', { ascending: false });
      } else {
        query = query
          .order('sort_order', { ascending: false })
          .order('created_at', { ascending: false });
      }

      // Apply pagination
      query = query.range(offset, offset + limit - 1);

      const { data: modules, error, count } = await query;

      if (error) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: '获取模块列表失败',
          cause: error,
        });
      }

      return {
        modules: (modules ?? []).map((module) => toPublicModule(module)),
        total: count ?? 0,
        hasMore: (count ?? 0) > offset + limit,
      };
    }),

  /**
   * Get featured modules (public endpoint)
   */
  getFeaturedModules: publicProcedure
    .input(z.object({
      limit: z.number().min(1).max(10).default(4),
    }).optional())
    .query(async ({ ctx, input }) => {
      const { limit = 4 } = input ?? {};
      const readClient = getPublicReadClient(ctx);

      const { data: modules, error } = await readClient
        .from('modules')
        .select(PUBLIC_MODULE_SELECT)
        .eq('active', true)
        .neq('id', simulationModule).eq('is_featured', true)
        .order('sort_order', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(limit);

      if (error) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: '获取精选模块失败',
          cause: error,
        });
      }

      return (modules ?? []).map((module) => toPublicModule(module));
    }),

  /**
   * Get module by ID (public endpoint)
   */
  getModuleById: publicProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const readClient = getPublicReadClient(ctx);
      const { data: module, error } = await readClient
        .from('modules')
        .select(PUBLIC_MODULE_SELECT)
        .eq('id', input.id)
        .eq('active', true)
        .single();

      if (error || !module || input.id === simulationModule) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: '模块不存在',
        });
      }

      return toPublicModule(module);
    }),

  /**
   * Increment an active module's usage count by exactly one.
   * Users never write usage_count; the server does a compare-and-swap with service_role, which
   * already owns modules writes (the old increment_module_usage RPC never existed on staging).
   */
  incrementUsage: protectedProcedure
    .input(z.object({ moduleId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      if (!ctx.hasSupabaseAdminPrivileges) {
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: '暂时无法记录使用次数' });
      }
      for (let attempt = 0; attempt < MODULE_USAGE_MAX_ATTEMPTS; attempt += 1) {
        const { data: module, error } = await ctx.supabaseAdmin
          .from('modules').select('usage_count').eq('id', input.moduleId).eq('active', true).maybeSingle();
        if (error) throw moduleUsageError(error);
        if (!module || input.moduleId === simulationModule) throw new TRPCError({ code: 'NOT_FOUND', message: '模块不存在' });
        const current = Number(module.usage_count ?? 0);
        const { data: updated, error: updateError } = await ctx.supabaseAdmin
          .from('modules').update({ usage_count: current + 1 })
          .eq('id', input.moduleId).eq('active', true).eq('usage_count', current).select('id');
        if (updateError) throw moduleUsageError(updateError);
        if ((updated ?? []).length === 1) return { success: true };
      }
      throw new TRPCError({ code: 'CONFLICT', message: '使用次数更新冲突，请稍后重试' });
    }),
});
