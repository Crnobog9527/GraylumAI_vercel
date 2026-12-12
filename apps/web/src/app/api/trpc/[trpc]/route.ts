import '@/lib/analytics/pvuv-scheduler';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { after, type NextRequest } from 'next/server';
import { revalidatePath } from 'next/cache';
import { createServerClient, serializeCookieHeader } from '@supabase/ssr';
import { createClient, isAuthRetryableFetchError, type SupabaseClient } from '@supabase/supabase-js';
import { appRouter } from '@repo/api/src/root';
import { withPlatformSecretRequest } from '@repo/api/src/services/platformSecrets/request';
import { withCatalogRequest } from '@repo/api/src/services/turn/settings/catalogCache';
import { readPageMaintenanceSetting } from '@repo/api/src/services/turn/settings/pageSettings';
import { createTRPCContext,createRuntimeBudget,withRuntimeBudget } from '@repo/api/src/trpc';

export const maxDuration = 300;
import { logServerError } from '@/lib/server-log';
import { resolveSupabaseCookieOptions } from '@/lib/site-config';
import { TRPC_MAX_BATCH_CALLS, trpcCallCount } from '@/lib/trpcBatchLimit';
import {
  isTrpcRequestAllowedDuringMaintenance,
  parseTrpcProcedurePaths,
} from '@/lib/trpc-maintenance';

function shouldFailClosedMaintenance(): boolean {
  if (process.env.VERCEL_ENV) {
    return process.env.VERCEL_ENV === 'production';
  }

  return process.env.NODE_ENV === 'production';
}

type MaintenanceRead = { read: Awaited<ReturnType<typeof readPageMaintenanceSetting>> } | { thrown: unknown } | null;

/** Sent together with the login check (Owner 12-10 DB-PERF: one login call, fewer round trips). The settled result is only
 * judged, logged or rethrown after login succeeds, so the rejection order and logs stay as they were. */
function startMaintenanceRead(admin: SupabaseClient | null, paths: string[]): Promise<MaintenanceRead> {
  if (!admin) return Promise.resolve(null);
  return readPageMaintenanceSetting(admin, paths).then(read => ({ read }), thrown => ({ thrown }));
}

function isMaintenanceModeEnabled(settled: MaintenanceRead) {
  if (!settled) {
    logServerError('system', 'trpc_service_role_key_missing');
    return shouldFailClosedMaintenance();
  }
  if ('thrown' in settled) throw settled.thrown;
  const { data, error } = settled.read;
  if (error) {
    logServerError('system', 'trpc_maintenance_mode_read_failed', {
      code: typeof error === 'object' && 'code' in error ? error.code : undefined,
    });
    return shouldFailClosedMaintenance();
  }
  return data?.value === true || data?.value === 'true';
}

// A request without a Supabase session cookie can never verify as signed in.
const SESSION_COOKIE = /^sb-.+-auth-token(?:\.\d+)?$/;

const handler = async (req: NextRequest) => {
  // The proxy refuses larger batches too; this holds when a request reaches the route without it (deep review 11-11 item 8).
  const url = new URL(req.url);
  if (trpcCallCount(url.pathname, url.searchParams) > TRPC_MAX_BATCH_CALLS) {
    return Response.json({ error: 'Bad Request', message: `一次最多 ${TRPC_MAX_BATCH_CALLS} 个请求` }, { status: 400 });
  }
  // Before authentication/maintenance: batched procedures share this deadline.
  const runtimeBudget=createRuntimeBudget();
  const paths = parseTrpcProcedurePaths(url.pathname);
  runtimeBudget.timing.setProcedures(paths);
  const cookieHeaders = new Headers();
  let response: Response;
  try {
    response = await withPlatformSecretRequest(() => withCatalogRequest(
      () => runtimeBudget.timing.run(() => handleTrpc(req, runtimeBudget, cookieHeaders, paths)), req.method === 'GET',
    ));
  } catch (error) {
    // Once Supabase rotates the session, even a failed request must deliver its replacement.
    if (!cookieHeaders.has('set-cookie')) throw error;
    logServerError('api', 'trpc_handler_failed_after_session_refresh');
    response = Response.json({ error: { code: 'INTERNAL_SERVER_ERROR', message: '请求处理失败' } }, { status: 500 });
  } finally {
    runtimeBudget.timing.release();
  }
  for (const cookie of cookieHeaders.getSetCookie()) response.headers.append('Set-Cookie', cookie);
  cookieHeaders.forEach((value, key) => {
    if (key !== 'set-cookie') response.headers.set(key, value);
  });
  return response;
};

async function handleTrpc(req: NextRequest, runtimeBudget: ReturnType<typeof createRuntimeBudget>, cookieHeaders: Headers, paths: string[]) {
  const budgetFetch=withRuntimeBudget(runtimeBudget,fetch,true);
  const hostname = new URL(req.url).hostname.toLowerCase();
  const authClient = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global:{fetch:budgetFetch},
      cookieOptions: resolveSupabaseCookieOptions(hostname),
      cookies: {
        getAll() {
          return req.cookies.getAll();
        },
        setAll(cookies, headers) {
          for (const { name, value, options } of cookies) {
            req.cookies.set(name, value);
            cookieHeaders.append('Set-Cookie', serializeCookieHeader(name, value, options));
          }
          for (const [name, value] of Object.entries(headers)) cookieHeaders.set(name, value);
        },
      },
    }
  );

  const admin = process.env.SUPABASE_SERVICE_ROLE_KEY
    ? createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY, { global: { fetch: budgetFetch } })
    : null;
  // A wholly allowlisted batch is admitted in both switch states; its public reader still uses anonymous RLS.
  // Signed out, only the public publishMonitor.features consumes the settings prepared here; every other procedure
  // refuses before reading them, so a stale session cookie that fails verification only widens an unused key list.
  const maybeSignedIn = req.cookies.getAll().some(({ name }) => SESSION_COOKIE.test(name));
  const maintenanceRead = isTrpcRequestAllowedDuringMaintenance(paths) ? null
    : startMaintenanceRead(admin, maybeSignedIn ? paths : paths.filter(p => p === 'publishMonitor.features'));

  let identity = await authClient.auth.getUser();
  if (isAuthRetryableFetchError(identity.error)) {
    identity = await authClient.auth.getUser();
    if (isAuthRetryableFetchError(identity.error)) {
      logServerError('api', 'trpc_service_unavailable', { reasonCode: 'AUTH_UNAVAILABLE' });
      return Response.json({ error: { code: 'SERVICE_UNAVAILABLE', message: '登录服务暂时不可用，请稍后重试' } }, { status: 503 });
    }
  }
  const { user } = identity.data;
  const maintenanceModeEnabled = maintenanceRead !== null && isMaintenanceModeEnabled(await maintenanceRead);

  if (maintenanceModeEnabled) {
    let isAdminUser = false;

    if (user) {
      const { data: profile } = await authClient
        .from('profiles')
        .select('role')
        .eq('id', user.id)
        .maybeSingle();

      isAdminUser = profile?.role === 'admin';
    }

    if (!isAdminUser) {
      logServerError('api', 'trpc_service_unavailable', { reasonCode: 'MAINTENANCE' });
      return new Response(
        JSON.stringify({
          error: {
            code: 'SERVICE_UNAVAILABLE',
            message: '系统维护中，暂时无法使用该接口',
          },
        }),
        {
          status: 503,
          headers: {
            'Content-Type': 'application/json',
          },
        }
      );
    }
  }

  return fetchRequestHandler({
    endpoint: '/api/trpc',
    req,
    router: appRouter,
    onError: ({ error, path }) => {
      if (error.code !== 'SERVICE_UNAVAILABLE') return;
      const procedure = path && /^[a-zA-Z][a-zA-Z0-9.]{0,160}$/.test(path) ? path : 'unknown';
      logServerError('api', 'trpc_service_unavailable', {
        procedure,
        reasonCode: 'retryAfter' in error ? 'RATE_LIMIT_BACKEND_UNAVAILABLE'
          : error.message === 'CONTENT_ERASURE_UNAVAILABLE' ? 'CONTENT_ERASURE_UNAVAILABLE' : 'PROCEDURE_UNAVAILABLE',
      });
    },
    createContext: () => createTRPCContext({
      headers: req.headers,
      runtimeBudget,
      user,
      supabaseAuth: authClient,
      supabaseAdmin: admin ?? undefined,
      pickerRead: req.method === 'GET' && paths.includes('runtime.choices')
        && paths.every(path => ['runtime.choices', 'fusionCompare.options', 'opc.catalog'].includes(path)),
      pageReadOnly: req.method === 'GET' && paths.some(path => path === 'user.getUserProfile' || path === 'credits.getBalance'),
      scheduleAfter: (task) => after(task),
      refreshPublicSite: () => revalidatePath('/', 'layout'),
      origin: new URL(req.url).origin,
    }),
  });
}

export { handler as GET, handler as POST };
