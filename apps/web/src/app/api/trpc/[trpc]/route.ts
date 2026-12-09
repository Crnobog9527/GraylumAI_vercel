import '@/lib/analytics/pvuv-scheduler';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { after, type NextRequest } from 'next/server';
import { revalidatePath } from 'next/cache';
import { createServerClient, serializeCookieHeader } from '@supabase/ssr';
import { createClient, isAuthRetryableFetchError } from '@supabase/supabase-js';
import { appRouter } from '@repo/api/src/root';
import { withPlatformSecretRequest } from '@repo/api/src/services/platformSecrets/request';
import { withCatalogRequest } from '@repo/api/src/services/turn/settings/catalogCache';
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

// DB-PERF PR-5a: the same short per-instance cache as the page proxy (proxy.ts), so a burst of API calls reads the
// switch once; turning maintenance on or off reaches the API within about two seconds, as it reaches the pages.
let maintenanceCache: { enabled: boolean; expiresAt: number } | null = null;

async function isMaintenanceModeEnabled(budgetFetch:typeof fetch): Promise<boolean> {
  if (maintenanceCache && maintenanceCache.expiresAt > Date.now()) {
    return maintenanceCache.enabled;
  }
  const enabled = await readMaintenanceMode(budgetFetch);
  maintenanceCache = { enabled: enabled.value, expiresAt: Date.now() + (enabled.read ? 2_000 : 1_000) };
  return enabled.value;
}

async function readMaintenanceMode(budgetFetch:typeof fetch): Promise<{ value: boolean; read: boolean }> {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    logServerError('system', 'trpc_service_role_key_missing');
    return { value: shouldFailClosedMaintenance(), read: false };
  }

  const maintenanceClient = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    {global:{fetch:budgetFetch}},
  );

  const { data, error } = await maintenanceClient
    .from('system_settings')
    .select('value')
    .eq('key', 'maintenance_mode')
    .maybeSingle();

  if (error) {
    logServerError('system', 'trpc_maintenance_mode_read_failed', {
      code: error.code,
    });
    return { value: shouldFailClosedMaintenance(), read: false };
  }

  return { value: data?.value === true || data?.value === 'true', read: true };
}

const handler = async (req: NextRequest) => {
  // The proxy refuses larger batches too; this holds when a request reaches the route without it (deep review 11-11 item 8).
  const url = new URL(req.url);
  if (trpcCallCount(url.pathname, url.searchParams) > TRPC_MAX_BATCH_CALLS) {
    return Response.json({ error: 'Bad Request', message: `一次最多 ${TRPC_MAX_BATCH_CALLS} 个请求` }, { status: 400 });
  }
  // Before authentication/maintenance: batched procedures share this deadline.
  const runtimeBudget=createRuntimeBudget();
  try {
    const procedurePaths = parseTrpcProcedurePaths(req.nextUrl.pathname);
    runtimeBudget.timing.setProcedures(procedurePaths);
  } catch {
    // Timing is measurement only; the maintenance check parses paths again.
  }
  const cookieHeaders = new Headers();
  let response: Response;
  try {
    response = await withPlatformSecretRequest(() => withCatalogRequest(
      () => runtimeBudget.timing.run(() => handleTrpc(req, runtimeBudget, cookieHeaders)), req.method === 'GET',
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

async function handleTrpc(req: NextRequest, runtimeBudget: ReturnType<typeof createRuntimeBudget>, cookieHeaders: Headers) {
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

  let identity = await authClient.auth.getUser();
  if (isAuthRetryableFetchError(identity.error)) {
    identity = await authClient.auth.getUser();
    if (isAuthRetryableFetchError(identity.error)) {
      logServerError('api', 'trpc_service_unavailable', { reasonCode: 'AUTH_UNAVAILABLE' });
      return Response.json({ error: { code: 'SERVICE_UNAVAILABLE', message: '登录服务暂时不可用，请稍后重试' } }, { status: 503 });
    }
  }
  const { user } = identity.data;
  const maintenanceModeEnabled = await isMaintenanceModeEnabled(budgetFetch);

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
      const procedurePaths = parseTrpcProcedurePaths(req.nextUrl.pathname);

      if (!isTrpcRequestAllowedDuringMaintenance(procedurePaths)) {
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
      scheduleAfter: (task) => after(task),
      refreshPublicSite: () => revalidatePath('/', 'layout'),
      origin: new URL(req.url).origin,
    }),
  });
}

export { handler as GET, handler as POST };
