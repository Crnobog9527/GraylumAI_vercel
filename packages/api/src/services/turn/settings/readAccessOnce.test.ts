/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// DB-PERF step 2: the read access check of a logged-in page batch is asked once per HTTP request, never reused after a
// failure, and never across requests. The page batch of the library used to ask it once per read (opc.library, opc.list).
import { describe, expect, it, vi } from 'vitest';
import { withCatalogRequest } from './catalogCache';
import { assertStagingReadAccess } from './stagingPolicy';

const actor = '00000000-0000-4000-8000-000000000001';
const staging = {
  V3_RUNTIME_STAGING_ENABLED: 'true', VERCEL: '1', VERCEL_PROJECT_PRODUCTION_URL: 'auth-staging.graylum.com',
  VERCEL_GIT_COMMIT_REF: 'staging', VERCEL_GIT_REPO_OWNER: 'Crnobog9527', VERCEL_GIT_REPO_SLUG: 'GraylumAI_vercel',
  V3_RUNTIME_STAGING_PROJECT_ID: 'test-project', VERCEL_PROJECT_ID: 'test-project',
  NEXT_PUBLIC_SUPABASE_URL: 'https://synthetic.supabase.co', V3_RUNTIME_STAGING_DATABASE_HOST: 'synthetic.supabase.co',
  V3_RUNTIME_STAGING_WINDOW_ID: '00000000-0000-4000-8000-000000000002',
};
const production = {
  V3_RUNTIME_PRODUCTION_ENABLED: 'true', VERCEL: '1', VERCEL_ENV: 'production',
  VERCEL_PROJECT_PRODUCTION_URL: 'app.graylum.com', VERCEL_GIT_COMMIT_REF: 'main',
  VERCEL_GIT_REPO_OWNER: 'Crnobog9527', VERCEL_GIT_REPO_SLUG: 'GraylumAI_vercel',
  V3_RUNTIME_PRODUCTION_PROJECT_ID: 'p', VERCEL_PROJECT_ID: 'p',
  NEXT_PUBLIC_SUPABASE_URL: 'https://prod.supabase.co', V3_RUNTIME_PRODUCTION_DATABASE_HOST: 'prod.supabase.co',
};

function database(answers: Array<{ data: unknown; error: unknown }>) {
  const rpc = vi.fn(async () => answers.shift() ?? { data: true, error: null });
  return { rpc } as unknown as Parameters<typeof assertStagingReadAccess>[0] & { rpc: typeof rpc };
}
const ok = { data: true, error: null };

describe.each([['staging', staging, 'runtime_test_actor_access'], ['production', production, 'runtime_production_access']])(
  'read access check on %s', (_name, env, procedure) => {
  it('asks once for every read of one page batch, and again in the next request', async () => {
    const db = database([ok, ok]);
    const batch = () => withCatalogRequest(() => Promise.all([
      assertStagingReadAccess(db, actor, env), assertStagingReadAccess(db, actor, env), assertStagingReadAccess(db, actor, env),
    ]), true);
    await batch();
    expect(db.rpc).toHaveBeenCalledTimes(1);
    expect(db.rpc).toHaveBeenCalledWith(procedure, { p_actor_id: actor });
    await batch();
    expect(db.rpc).toHaveBeenCalledTimes(2);
  });

  it('keeps no failure: a refused check is asked again by the next read and still refuses', async () => {
    const refused = { data: null, error: { code: '42501', message: 'denied' } };
    const db = database([refused, refused]);
    await withCatalogRequest(async () => {
      await expect(assertStagingReadAccess(db, actor, env)).rejects.toThrow();
      await expect(assertStagingReadAccess(db, actor, env)).rejects.toThrow();
    }, true);
    expect(db.rpc).toHaveBeenCalledTimes(2);
  });

  it('a write request (and any call outside a page batch) asks every time, as before', async () => {
    const db = database([ok, ok, ok, ok]);
    await withCatalogRequest(async () => {
      await assertStagingReadAccess(db, actor, env);
      await assertStagingReadAccess(db, actor, env);
    });
    await assertStagingReadAccess(db, actor, env);
    await assertStagingReadAccess(db, actor, env);
    expect(db.rpc).toHaveBeenCalledTimes(4);
  });

  it('does not reuse one actor\'s answer for another', async () => {
    const db = database([ok, ok]);
    const other = '00000000-0000-4000-8000-000000000009';
    await withCatalogRequest(() => Promise.all([assertStagingReadAccess(db, actor, env), assertStagingReadAccess(db, other, env)]), true);
    expect(db.rpc).toHaveBeenCalledTimes(2);
  });
});
