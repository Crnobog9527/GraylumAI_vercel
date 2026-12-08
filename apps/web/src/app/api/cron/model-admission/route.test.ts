/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { beforeEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
const mocks = vi.hoisted(() => ({ auth: vi.fn(), client: vi.fn(), tick: vi.fn() }));
vi.mock('@/lib/cron-auth', () => ({ validateCronRequest: mocks.auth, createCronServiceClient: mocks.client }));
vi.mock('@repo/api/src/services/modelAdmission/runner', () => ({ tickAdmission: mocks.tick }));
import { GET, maxDuration } from './route';
const request = () => new Request('https://synthetic.test/api/cron/model-admission');
beforeEach(() => { vi.resetAllMocks(); mocks.client.mockReturnValue({ synthetic: true }); mocks.tick.mockResolvedValue('idle'); });

it('denies an unauthenticated call before touching the database or any paid step', async () => {
  mocks.auth.mockReturnValue(new Response('Unauthorized', { status: 401 }));
  expect((await GET(request())).status).toBe(401);
  expect(mocks.client).not.toHaveBeenCalled();
  expect(mocks.tick).not.toHaveBeenCalled();
});

it('runs one admission step with the service client and reports what it did', async () => {
  mocks.tick.mockResolvedValue('continued');
  const response = await GET(request());
  expect(mocks.auth).toHaveBeenCalledWith(expect.any(Request), 'model-admission');
  expect(mocks.tick).toHaveBeenCalledWith({ synthetic: true });
  expect(await response.json()).toEqual({ success: true, outcome: 'continued' });
});

it('fails closed without configuration or when the step throws, without leaking the error', async () => {
  mocks.client.mockReturnValue(null);
  expect((await GET(request())).status).toBe(500);
  expect(mocks.tick).not.toHaveBeenCalled();
  mocks.client.mockReturnValue({ synthetic: true });
  mocks.tick.mockRejectedValue(new Error('MODEL_ADMISSION_STATE_UNAVAILABLE'));
  const response = await GET(request());
  expect(response.status).toBe(500);
  expect(JSON.stringify(await response.json())).not.toContain('STATE_UNAVAILABLE');
});

it('is scheduled every minute with the full five-minute limit the runner plans for', () => {
  expect(maxDuration).toBe(300);
  const crons = JSON.parse(readFileSync(new URL('../../../../../vercel.json', import.meta.url), 'utf8')).crons;
  expect(crons).toContainEqual({ path: '/api/cron/model-admission', schedule: '* * * * *' });
});
