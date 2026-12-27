/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui } from '@playwright/test';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { expect, it, vi } from 'vitest';
import { router } from '@repo/api/src/trpc';
import { growthRouter } from '../../../../../../packages/api/src/routers/growth';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

vi.mock('../../../../../../packages/api/src/services/redisRateLimiter', () => ({checkMinuteRateLimit: async () => ({success:true})}));
const id = (n: number) => '41000000-0000-4000-8000-' + String(n).padStart(12, '0');
const businessId = id(2);
const entry = `
  import { createElement as h } from 'react';
  import { createRoot } from 'react-dom/client';
  import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
  import { httpLink } from '@trpc/client';
  import { trpc } from '@/trpc/client';
  import { History } from '@/components/workspace-v3/goal-canvas/history';
  const client = trpc.createClient({links:[httpLink({url:'/trpc'})]});
  const queryClient = new QueryClient();
  createRoot(document.getElementById('root')).render(h(trpc.Provider,{client,queryClient},
    h(QueryClientProvider,{client:queryClient},h(History,{actor:'${id(1)}',businessId:'${businessId}',back:()=>{}}))));
`;

it('opens stage history through the real tRPC hooks and router, including the next cursor', async () => {
  const calls: string[] = [];
  const api = router({ growth: growthRouter });
  const db = {
    from(table: string) {
      const row = table === 'system_settings' ? { value: { version: 1, enabled: true, userIds: [id(1)] } }
        : { id: id(1), role: 'user', status: 'active', credits: 0, nickname: 'n' };
      const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: row }), single: async () => ({ data: row }) };
      return query;
    },
    async rpc(name: string, args: { sid?: string; p_cursor?: string }) {
      calls.push(name + ':' + (args.sid ?? args.p_cursor ?? 'first'));
      const first = args.sid ? args.sid === id(4) : !args.p_cursor;
      const stage = { id:first ? id(4) : id(3), number:first ? 2 : 1, revision:1, planRevision:0, timeZone:'UTC',
        today:'2026-12-31', ended:true, startsOn:first ? '2026-12-01':'2026-11-01', endExclusive:first ? '2026-12-29':'2026-11-29' };
      const base = { businessId, asOf:'2026-12-31T00:00:00Z', stage, goals:[] };
      const data = name === 'stage_history_list' ? { ...base, rows:[stage], nextCursor:first ? id(4) : null }
        : name === 'stage_history_receipts' ? { ...base, receipts:[] }
        : { ...base, today:stage.today, daysFrom:stage.startsOn, dailyTasks:null, slots:[], days:[], waiting:[],
          undated:[], posts:[], connections:[], publications:[], tries:[] };
      return { data, error:null };
    },
  };
  const html = await buildWorkspacePage('',entry);
  const browser = await chromium.launch();
  try {
    const { page, errors } = await openTab(browser,html);
    const statuses: number[] = [];
    await page.route('**/trpc/**',async route => {
      const response = await fetchRequestHandler({endpoint:'/trpc',router:api,req:new Request(route.request().url()),
        createContext:async () => ({headers:new Headers(),user:{id:id(1),app_metadata:{provider:'email'},user_metadata:{email_verified:true}},
          isEmailVerified:true,authProvider:'email',supabase:db,supabaseAuth:db,supabasePublic:{},supabaseAdmin:db,hasSupabaseAdminPrivileges:true} as never)});
      statuses.push(response.status);
      await route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});
    });
    await page.goto(ORIGIN+'/app/workspace');
    await ui(page.getByText(/第 2 阶段 · 四周实绩/)).toBeVisible();
    await ui(page.getByText(/目标调整记录/)).toBeVisible();
    await page.getByText('查看更早阶段').click({timeout:5000});
    await page.getByRole('button',{name:/第 1 阶段/}).click({timeout:5000});
    await ui(page.getByText(/第 1 阶段 · 四周实绩/)).toBeVisible();
    await ui(page.getByText(/目标调整记录/)).toBeVisible();
    expect(calls.filter(c => c.startsWith('stage_history_list'))).toEqual(['stage_history_list:first','stage_history_list:'+id(4)]);
    expect(statuses).toEqual(Array(6).fill(200));
    expect(errors).toEqual([]);
  } finally { await browser.close(); }
},60000);
