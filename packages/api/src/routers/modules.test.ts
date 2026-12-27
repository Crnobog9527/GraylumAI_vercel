import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PUBLIC_MODULE_SELECT, getPublicReadClient, modulesRouter, toPublicModule } from './modules';

const PUBLIC_DISPLAY_MODULE_FIELDS = [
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
];

// The columns added after those migrations (MEMBER-ONLY-MODULES, its own grant migration below).
const PUBLIC_SELECT_FIELDS = [...PUBLIC_DISPLAY_MODULE_FIELDS, 'required_member_level'];

const INTERNAL_MODULE_FIELDS = [
  'prompt_content',
  'system_prompt',
  'user_prompt_template',
  'model_id',
  'created_by',
];

describe('toPublicModule', () => {
  it('omits internal prompt fields from public module payloads', () => {
    const result = toPublicModule({
      id: 'module-1',
      title: 'Public module',
      description: 'safe description',
      full_description: 'safe long description',
      icon: 'Sparkles',
      category: 'writing',
      platform: 'all',
      features: ['feature-a'],
      examples: ['example-a'],
      preparation_questions: ['question-a'],
      usage_count: 42,
      credits_multiplier: '1.00',
      sort_order: 1,
      is_featured: true,
      active: true,
      created_at: '2026-03-27T00:00:00.000Z',
      updated_at: '2026-03-27T00:00:00.000Z',
      image_url: 'https://example.com/module.png',
      badge_type: 'recommend',
      badge_text: 'Featured',
      credits_display: '10 credits',
      link_url: '/marketplace?module=module-1',
      link_module_id: '00000000-0000-4000-8000-000000000001',
      prompt_content: 'secret prompt body',
      system_prompt: 'secret system prompt',
      user_prompt_template: 'secret user template',
      model_id: 'model-1',
      created_by: 'admin-1',
    });

    expect(result).toEqual({
      id: 'module-1',
      title: 'Public module',
      description: 'safe description',
      full_description: 'safe long description',
      icon: 'Sparkles',
      category: 'writing',
      platform: 'all',
      features: ['feature-a'],
      examples: ['example-a'],
      preparation_questions: ['question-a'],
      usage_count: 42,
      credits_multiplier: '1.00',
      sort_order: 1,
      is_featured: true,
      active: true,
      created_at: '2026-03-27T00:00:00.000Z',
      updated_at: '2026-03-27T00:00:00.000Z',
      image_url: 'https://example.com/module.png',
      badge_type: 'recommend',
      badge_text: 'Featured',
      credits_display: '10 credits',
      link_url: '/marketplace?module=module-1',
      link_module_id: '00000000-0000-4000-8000-000000000001',
      required_member_level: null,
    });

    for (const field of INTERNAL_MODULE_FIELDS) {
      expect(result).not.toHaveProperty(field);
    }
  });
});

describe('getPublicReadClient', () => {
  it('uses the public client even when admin credentials are configured', () => {
    const publicClient = { role: 'public' };
    const adminClient = { role: 'admin' };

    expect(
      getPublicReadClient({
        supabase: { role: 'auth-scoped' } as any,
        supabasePublic: publicClient as any,
        supabaseAdmin: adminClient as any,
        hasSupabaseAdminPrivileges: true,
      }),
    ).toBe(publicClient);
  });
});

describe('PUBLIC_MODULE_SELECT', () => {
  it('selects only public module columns', () => {
    const selectedColumns = PUBLIC_MODULE_SELECT.split(',');

    expect(PUBLIC_MODULE_SELECT).not.toBe('*');
    expect(selectedColumns).toEqual(PUBLIC_SELECT_FIELDS);
    for (const field of INTERNAL_MODULE_FIELDS) {
      expect(selectedColumns).not.toContain(field);
    }
  });
});

describe('member-only module level migration', () => {
  it('adds the nullable level column, checks its values and grants only that column for public reads', () => {
    const migrationSql = readFileSync(
      new URL('../../../db/migrations/0506_modules_required_member_level.sql', import.meta.url),
      'utf8',
    );
    expect(migrationSql).toContain('ADD COLUMN IF NOT EXISTS required_member_level text;');
    expect(migrationSql).toContain("required_member_level IS NULL OR required_member_level IN ('pro', 'gold')");
    expect(migrationSql).toContain('GRANT SELECT (required_member_level) ON TABLE public.modules TO anon, authenticated;');
    expect(migrationSql).not.toMatch(/DEFAULT\s+'/);
    for (const field of INTERNAL_MODULE_FIELDS) {
      expect(migrationSql).not.toContain(`GRANT SELECT (${field}`);
    }
  });
});

describe('public module display field migration', () => {
  it('grants display fields without granting prompt internals', () => {
    const migrationSql = readFileSync(
      new URL('../../../db/migrations/0036_public_module_display_fields.sql', import.meta.url),
      'utf8',
    );
    const grantBlock = migrationSql.match(
      /GRANT SELECT \(([\s\S]*?)\) ON TABLE public\.modules TO anon, authenticated;/,
    )?.[1];

    expect(grantBlock).toBeDefined();
    for (const field of [
      'image_url',
      'badge_type',
      'badge_text',
      'credits_display',
      'link_url',
      'link_module_id',
    ]) {
      expect(migrationSql).toContain(`ADD COLUMN IF NOT EXISTS ${field}`);
    }
    for (const field of PUBLIC_DISPLAY_MODULE_FIELDS) {
      expect(grantBlock).toContain(field);
    }
    for (const field of INTERNAL_MODULE_FIELDS) {
      expect(grantBlock).not.toContain(field);
    }
  });
});

describe('module boolean flag migration', () => {
  it('normalizes text or boolean module flags without grants or seeds', () => {
    const migrationSql = readFileSync(
      new URL('../../../db/migrations/0038_normalize_module_boolean_flags.sql', import.meta.url),
      'utf8',
    );

    expect(migrationSql).toContain('ALTER COLUMN active TYPE boolean');
    expect(migrationSql).toContain('ALTER COLUMN is_featured TYPE boolean');
    expect(migrationSql).toContain('active::text');
    expect(migrationSql).toContain('is_featured::text');
    expect(migrationSql).toContain("IN ('true', 't', '1', 'yes', 'on')");
    expect(migrationSql).toContain('USING (active IS TRUE)');
    expect(migrationSql).toContain('DROP POLICY IF EXISTS "modules_select_active_public"');
    expect(migrationSql.indexOf('DROP POLICY IF EXISTS "modules_select_active_public"')).toBeLessThan(
      migrationSql.indexOf('ALTER COLUMN active TYPE boolean'),
    );
    expect(migrationSql.indexOf('ALTER COLUMN active TYPE boolean')).toBeLessThan(
      migrationSql.indexOf('CREATE POLICY "modules_select_active_public"'),
    );
    expect(migrationSql).not.toMatch(/\bGRANT\b/i);
    expect(migrationSql).not.toMatch(/\bINSERT\s+INTO\b/i);
  });
});

describe('module policy shape migration', () => {
  it('reconciles module policies without column changes, grants, seeds, or prompt cleanup', () => {
    const migrationSql = readFileSync(
      new URL('../../../db/migrations/0039_normalize_module_policy_shape.sql', import.meta.url),
      'utf8',
    );

    expect(migrationSql.match(/DROP POLICY IF EXISTS/g) ?? []).toHaveLength(7);
    expect(migrationSql.match(/CREATE POLICY/g) ?? []).toHaveLength(2);

    for (const policyName of [
      'modules_select_active',
      'Anyone can view active modules',
      'modules_select_active_public',
      'modules_admin_all',
      'modules_select_admin',
      'Admins can manage modules',
      'Allow read access to modules',
    ]) {
      expect(migrationSql).toContain(`EXECUTE 'DROP POLICY IF EXISTS "${policyName}" ON public.modules';`);
    }

    expect(migrationSql).toContain('CREATE POLICY "modules_select_active_public"');
    expect(migrationSql).toContain('TO anon, authenticated');
    expect(migrationSql).toContain('USING (active IS TRUE)');
    expect(migrationSql).toContain('CREATE POLICY "modules_select_admin"');
    expect(migrationSql).toContain('TO authenticated');
    expect(migrationSql).toContain('FROM public.profiles p');
    expect(migrationSql).toContain("AND p.role = 'admin'");
    expect(migrationSql).toContain("AND p.status = 'active'");
    expect(migrationSql).not.toMatch(/FOR\s+ALL/i);
    expect(migrationSql).not.toMatch(/ALTER\s+TABLE/i);
    expect(migrationSql).not.toMatch(/\bGRANT\b/i);
    expect(migrationSql).not.toMatch(/\bREVOKE\b/i);
    expect(migrationSql).not.toMatch(/\bINSERT\s+INTO\b/i);
    expect(migrationSql).not.toMatch(/\bUPDATE\b/i);
    expect(migrationSql).not.toMatch(/\bDELETE\b/i);
    expect(migrationSql).not.toMatch(/\bTRUNCATE\b/i);
    expect(migrationSql).not.toMatch(/\bseed\b/i);
    expect(migrationSql).not.toMatch(/copy\s+production\s+data/i);
    expect(migrationSql).not.toContain('public.prompts');
  });
});

describe('module public grant reconciliation migration', () => {
  it('revokes client-role non-select grants and preserves canonical public selects only', () => {
    const migrationSql = readFileSync(
      new URL('../../../db/migrations/0040_reconcile_module_public_grants.sql', import.meta.url),
      'utf8',
    );
    const grantBlock = migrationSql.match(
      /GRANT SELECT \(([\s\S]*?)\) ON TABLE public\.modules TO anon, authenticated/,
    )?.[1];

    expect(migrationSql).toContain('Grants-only reconciliation for public.modules anon/authenticated access');
    expect(migrationSql).toContain("to_regclass('public.modules') IS NOT NULL");
    expect(migrationSql).toContain('REVOKE SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.modules FROM anon, authenticated');
    expect(migrationSql).toContain("REVOKE INSERT (%s) ON TABLE public.modules FROM anon, authenticated");
    expect(migrationSql).toContain("REVOKE UPDATE (%s) ON TABLE public.modules FROM anon, authenticated");
    expect(migrationSql).toContain("REVOKE REFERENCES (%s) ON TABLE public.modules FROM anon, authenticated");

    for (const field of INTERNAL_MODULE_FIELDS) {
      expect(migrationSql).toContain(`'${field}'`);
    }
    expect(migrationSql).toContain('REVOKE SELECT (%s) ON TABLE public.modules FROM anon, authenticated');

    expect(grantBlock).toBeDefined();
    const grantColumns = grantBlock
      ?.split(',')
      .map((column) => column.trim())
      .filter(Boolean);
    expect(grantColumns).toEqual(PUBLIC_DISPLAY_MODULE_FIELDS);
    for (const field of INTERNAL_MODULE_FIELDS) {
      expect(grantColumns).not.toContain(field);
    }

    const publicReferences = [...migrationSql.matchAll(/public\.[a-z_]+/g)].map((match) => match[0]);
    expect([...new Set(publicReferences)]).toEqual(['public.modules']);
    expect(migrationSql).toContain('public.modules');
    expect(migrationSql).not.toContain('public.prompts');
    expect(migrationSql).not.toMatch(/\bINSERT\s+INTO\b/i);
    expect(migrationSql).not.toMatch(/\bUPDATE\s+public\./i);
    expect(migrationSql).not.toMatch(/\bDELETE\s+FROM\b/i);
    expect(migrationSql).not.toMatch(/\bTRUNCATE\s+public\./i);
    expect(migrationSql).not.toMatch(/\bDROP\s+TABLE\b/i);
    expect(migrationSql).not.toMatch(/\bCREATE\s+POLICY\b/i);
    expect(migrationSql).not.toMatch(/\bDROP\s+POLICY\b/i);
  });
});

type ModuleRow = Record<string, any>;

function createModulesCaller(rows: ModuleRow[] = []) {
  const operations: Array<Record<string, unknown>> = [];
  const supabasePublic = {
    from(table: string) {
      operations.push({ op: 'from', table });
      const filters: Array<{ column: string; value: unknown; exclude?: boolean }> = [];
      const orders: Array<{ column: string; ascending?: boolean }> = [];

      const executeRows = () => {
        const filtered = rows.filter((row) =>
          filters.every((filter) => (row[filter.column] === filter.value) !== !!filter.exclude),
        );

        return [...filtered].sort((a, b) => {
          for (const order of orders) {
            const left = a[order.column];
            const right = b[order.column];
            if (left === right) continue;
            const direction = order.ascending ? 1 : -1;
            return left > right ? direction : -direction;
          }
          return 0;
        });
      };

      const builder = {
        select(columns: string, options?: unknown) {
          operations.push({ op: 'select', columns, options });
          return builder;
        },
        neq(column: string, value: unknown) {
          operations.push({ op: 'neq', column, value });
          filters.push({ column, value, exclude: true });
          return builder;
        },
        eq(column: string, value: unknown) {
          operations.push({ op: 'eq', column, value });
          filters.push({ column, value });
          return builder;
        },
        order(column: string, options?: { ascending?: boolean }) {
          operations.push({ op: 'order', column, ascending: options?.ascending });
          orders.push({ column, ascending: options?.ascending });
          return builder;
        },
        range(from: number, to: number) {
          operations.push({ op: 'range', from, to });
          const result = executeRows();
          return Promise.resolve({ data: result.slice(from, to + 1), error: null, count: result.length });
        },
        limit(limit: number) {
          operations.push({ op: 'limit', limit });
          return Promise.resolve({ data: executeRows().slice(0, limit), error: null });
        },
        single() {
          const [row] = executeRows();
          return Promise.resolve(row
            ? { data: row, error: null }
            : { data: null, error: { code: 'PGRST116' } });
        },
      };

      return builder;
    },
  };

  return {
    operations,
    caller: modulesRouter.createCaller({
      supabase: supabasePublic,
      supabasePublic,
      supabaseAdmin: {},
      hasSupabaseAdminPrivileges: false,
    } as any),
  };
}

describe('modulesRouter public marketplace queries', () => {
  it('lists only active modules using admin-controlled sort order before created date', async () => {
    const { caller, operations } = createModulesCaller([
      { id: '41500000-0000-4000-8000-000000004403', title: 'Simulation', active: true, sort_order: 1000 },
      { id: 'inactive', title: 'Inactive', active: false, is_featured: true, sort_order: 999, created_at: '2026-01-03' },
      { id: 'second', title: 'Second', active: true, is_featured: false, sort_order: 10, created_at: '2026-01-02' },
      { id: 'first', title: 'First', active: true, is_featured: true, sort_order: 99, created_at: '2026-01-01' },
    ]);

    const result = await caller.getModules({ limit: 12, offset: 0, sortBy: 'newest' });

    expect(result.modules.map((module) => module.id)).toEqual(['first', 'second']);

    expect(operations).toEqual(expect.arrayContaining([
      { op: 'from', table: 'modules' },
      { op: 'eq', column: 'active', value: true },
      { op: 'neq', column: 'id', value: '41500000-0000-4000-8000-000000004403' },
      { op: 'order', column: 'sort_order', ascending: false },
      { op: 'order', column: 'created_at', ascending: false },
      { op: 'range', from: 0, to: 11 },
    ]));
  });

  it('returns featured modules from active featured rows ordered by admin sort order', async () => {
    const { caller, operations } = createModulesCaller([
      { id: 'inactive-featured', active: false, is_featured: true, sort_order: 999, created_at: '2026-01-04' },
      { id: 'not-featured', active: true, is_featured: false, sort_order: 998, created_at: '2026-01-03' },
      { id: 'featured-second', active: true, is_featured: true, sort_order: 10, created_at: '2026-01-02' },
      { id: 'featured-first', active: true, is_featured: true, sort_order: 20, created_at: '2026-01-01' },
    ]);

    const result = await caller.getFeaturedModules({ limit: 4 });

    expect(result.map((module) => module.id)).toEqual(['featured-first', 'featured-second']);

    expect(operations).toEqual(expect.arrayContaining([
      { op: 'from', table: 'modules' },
      { op: 'eq', column: 'active', value: true },
      { op: 'neq', column: 'id', value: '41500000-0000-4000-8000-000000004403' },
      { op: 'eq', column: 'is_featured', value: true },
      { op: 'order', column: 'sort_order', ascending: false },
      { op: 'order', column: 'created_at', ascending: false },
      { op: 'limit', limit: 4 },
    ]));
  });

  it('requires active modules when resolving a marketplace module by id', async () => {
    const { caller, operations } = createModulesCaller([
      { id: '00000000-0000-4000-8000-000000000001', active: false, title: 'Hidden' },
    ]);

    await expect(caller.getModuleById({
      id: '00000000-0000-4000-8000-000000000001',
    })).rejects.toMatchObject({ code: 'NOT_FOUND' });

    expect(operations).toEqual(expect.arrayContaining([
      { op: 'eq', column: 'id', value: '00000000-0000-4000-8000-000000000001' },
      { op: 'eq', column: 'active', value: true },
    ]));
  });
});
