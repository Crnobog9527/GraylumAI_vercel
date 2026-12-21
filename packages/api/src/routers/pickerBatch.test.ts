/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { afterEach, expect, it, vi } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { type createTRPCContext, router } from '../trpc';
import { opcRouter } from './opc';
import { runtimeRouter } from './runtime';
import { fusionCompareRouter } from './fusionCompare';
import { DEFAULT_FUSION_SETTINGS } from '../services/fusion/settings';
import { clearCatalogCache, withCatalogRequest } from '../services/turn/settings/catalogCache';
import { readPageMaintenanceSetting } from '../services/turn/settings/pageSettings';
import { configuredReasoning } from '../services/__tests__/fixtures/runtimeReasoning';
import { openRouterAccount } from '../services/models/openRouterKey';
import { resetPlatformSecretCacheForTests } from '../services/platformSecrets/reader';
import { actorId, fixture } from '../services/__tests__/entitlementsFixture';

afterEach(() => { vi.unstubAllEnvs(); clearCatalogCache(); resetPlatformSecretCacheForTests(); });

it.each([0, 2])('bounds a cold picker batch with %i listed models and keeps membership status live', async modelCount => {
  const ids = [actorId, '00000000-0000-4000-8000-000000000002'];
  const windowModels = ids.map((id, i) => ({
    id, name: 'Test ' + i, model_id: 'test/model' + i, is_active: 'true', provider: 'openrouter',
    max_tokens: 8192, input_limit: 32000, api_endpoint: 'https://openrouter.ai/api/v1', config: configuredReasoning('test/model' + i),
  }));
  const listed = windowModels.slice(0, modelCount);
  const fakeUrl = 'https://synthetic.supabase.co';
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: fakeUrl, VERCEL: '1', VERCEL_PROJECT_PRODUCTION_URL: 'auth-staging.graylum.com',
    VERCEL_GIT_COMMIT_REF: 'staging', VERCEL_GIT_REPO_OWNER: 'Crnobog9527', VERCEL_GIT_REPO_SLUG: 'GraylumAI_vercel',
    VERCEL_PROJECT_ID: 'test-project', V3_RUNTIME_STAGING_PROJECT_ID: 'test-project', V3_RUNTIME_STAGING_ENABLED: 'true',
    V3_RUNTIME_STAGING_DATABASE_HOST: 'synthetic.supabase.co', V3_RUNTIME_STAGING_WINDOW_ID: actorId,
    V3_RUNTIME_PRODUCTION_PROJECT_ID: undefined,
  };
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  const f = fixture('gold');
  const settings = [...f.rows.system_settings!, { key: 'fusion_settings', value: { ...DEFAULT_FUSION_SETTINGS,
    compare: { ...DEFAULT_FUSION_SETTINGS.compare, enabled: true, allowedModelIds: ids, defaultModelIds: ids, maxBudgetUsd: '1' } } }];
  const calls: string[] = [];
  // Exercise the normal tRPC batch, router, policy checks and Supabase SDK. Only the database transport
  // is synthetic. No published Skills or chargeable compare profile. Ordinary models can still be listed.
  const databaseFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe(fakeUrl);
    const table = url.pathname.replace('/rest/v1/', '');
    calls.push(table);
    switch (table) {
      case 'rpc/runtime_test_policy':
        return Response.json({ id: actorId, expiresAt: '2099-01-01T00:00:00Z', creditsPerUsd: '1000', multiplier: '1',
          callPolicies: windowModels.map(row => ({
            modelId: row.id, provider: 'openrouter', account: openRouterAccount('synthetic-display'), model: row.model_id,
            protocol: 'openrouter-chat-v1', upperUsd: '0.064', inputLimit: 8000, outputLimit: 8192,
            automaticRetry: false, hiddenTools: false, lookupSupported: true,
            providerLimits: { providerSlug: 'synthetic/fp8', contextTokens: 32000, promptUsdPerMillion: '2', completionUsdPerMillion: '0', requestUsd: '0' },
          })) });
      case 'rpc/catalog_versions_snapshot': return Response.json({ enabled: false, settings: 1, models: 1, skills: 1 });
      case 'rpc/pay_common_membership_facts': return Response.json({ subscriptions: [], latest_order: null });
      case 'rpc/platform_secret_read': return Response.json('synthetic-display');
      case 'profiles': return Response.json(f.rows.profiles![0]);
      case 'membership_plans': return Response.json([f.rows.membership_plans![2]]);
      case 'system_settings': {
        const key = url.searchParams.get('key') ?? '';
        const rows = settings.filter(row => key.startsWith('eq.') ? key.slice(3) === row.key : key.includes(String(row.key)));
        const single = new Headers(init?.headers).get('accept')?.includes('vnd.pgrst.object');
        return Response.json(single ? rows[0] : rows);
      }
      case 'ai_models': return Response.json(listed);
      case 'modules': return Response.json(url.searchParams.has('id')
        ? [{ id: actorId, skill_id: null, title: 'Members only', model_id: null, required_member_level: 'gold' }]
        : [{ id: actorId, active: true }]);
      case 'payment_orders': case 'rpc/artifact_query': return Response.json([]);
      default: throw new Error('Unexpected database operation: ' + table);
    }
  };
  const createDb = () => createClient(fakeUrl, 'synthetic', { global: { fetch: databaseFetch }, auth: { persistSession: false, autoRefreshToken: false } });
  const db = createDb(), userDb = createDb();
  const paths = 'fusionCompare.options,runtime.choices,opc.catalog';
  const req = new Request('http://localhost/api/trpc/' + paths + '?batch=1');
  const app = router({ fusionCompare: fusionCompareRouter, runtime: runtimeRouter, opc: opcRouter });
  const response = await withCatalogRequest(async () => {
    await readPageMaintenanceSetting(db, paths.split(','));
    return fetchRequestHandler({ req, endpoint: '/api/trpc', router: app,
      createContext: () => ({ ...f.context, pickerRead: true, supabaseAuth: userDb, supabaseAdmin: db, supabase: userDb } as Awaited<ReturnType<typeof createTRPCContext>>),
    });
  }, true);
  const results = await response.json();
  expect(response.status).toBe(200);
  expect(results).toMatchObject([
    { result: { data: { enabled: true, usable: false } } },
    { result: { data: { models: listed.map(({ id }) => ({ id })), skills: [] } } },
    { result: { data: [] } },
  ]);
  const count = (table: string) => calls.filter(call => call === table).length;
  // Maintenance, picker settings and per-model eligibility share the same request's setting rows.
  expect(count('system_settings')).toBe(1);
  expect(count('membership_plans')).toBe(1);
  expect(count('rpc/pay_common_membership_facts')).toBe(1);
  expect(count('modules')).toBe(2); // user visibility and private bindings
  expect(count('ai_models')).toBe(1);
  expect(count('profiles')).toBe(1); // admission also reads the deletion flag for the picker
  expect(calls.length).toBeLessThanOrEqual(13);
});
