/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { guardTestRun } from '../../../db/tests/test-cleanup.mjs';

// The test process outlives the synchronous setup script and owns the database.
export function paymentDatabase(root: string) {
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  const endpoint = execFileSync('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'],
    { env, encoding: 'utf8' }).trim();
  assert.ok(endpoint.startsWith('unix:///') && !endpoint.includes('\n'));
  const guard = guardTestRun(endpoint);
  const result = execFileSync(process.execPath, [resolve(root, 'packages/db/tests/pay-common/decline-local-db.mjs'), '--local-only'],
    { env: { ...env, PAYMENT_TEST_OWNER: guard.owner, PAYMENT_TEST_HOST: endpoint }, encoding: 'utf8', timeout: 240000 });
  const local: { endpoint: string; name: string; steps: number } = JSON.parse(result);
  assert.equal(local.endpoint, endpoint);
  return { ...local, guard };
}
