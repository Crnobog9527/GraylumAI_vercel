/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const sim = options => ['--input-type=module', '-e',
  `import { startStack } from './scripts/e2e-sim/stack.mjs';
   await startStack({root:process.cwd(), ${options}});`];
const limiter = options => ['--input-type=module', '-e',
  `import { createLocalRateLimit } from './packages/db/tests/v3/local-rate-limit.mjs';
   await createLocalRateLimit({tag:'direct', ${options}}).start();`];
const workbench = ['packages/db/tests/v3/run-workbench.mjs', '--runtime-only', '--with-staging-schema', '--without-app', '--schema-from-files'];

// Exercise the actual entry points with no host Docker access or dependency installation.
async function launch(t, args) {
  const dir = mkdtempSync(join(tmpdir(), 'test-disposal-'));
  const log = join(dir, 'calls');
  const id = 'a'.repeat(64), network = 'b'.repeat(64);
  const isLimiter = args[2]?.includes('createLocalRateLimit');
  const key = isLimiter ? 'local-rate-limit' : 'test-run';
  for (const name of ['git', 'pnpm']) writeFileSync(join(dir, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(dir, 'docker'), `#!/bin/sh
echo "$*" >> "${log}"
case "$*" in
  *" inspect "*) echo "No such object" >&2; exit 1;;
  *pg_isready*) exit 1;;
  port*) echo 127.0.0.1:1;;
  "ps "*io.graylum.${key}=*) echo ${id};;
  "network ls "*io.graylum.${key}=*) echo ${network};;
esac
`, { mode: 0o755 });
  const runner = spawn(process.execPath, args, { env: { PATH: dir, HOME: dir, TMPDIR: dir }, stdio: 'ignore' });
  t.after(() => {
    if (runner.exitCode === null && !runner.signalCode) runner.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  });
  const until = async needle => {
    for (let i = 0; i < 200; i++) {
      const calls = existsSync(log) ? readFileSync(log, 'utf8') : '';
      if (calls.includes(needle)) return calls;
      await delay(50);
    }
    assert.fail('Missing Docker call: ' + needle);
  };
  const startup = await until(isLimiter ? 'port direct-srh' : 'pg_isready');
  runner.kill('SIGKILL');
  return { startup, until, id, network };
}

for (const [name, args] of [['direct simulation', sim('')], ['standalone limiter', limiter('')], ['workbench', workbench]]) {
  test(name + ' reclaims only its run after SIGKILL', async t => {
    const { startup, until, id, network } = await launch(t, args);
    const label = startup.match(/--label (io\.graylum\.[a-z-]+=[a-f0-9-]{36})/)?.[1];
    assert.ok(label, 'missing unique owner label');
    for (const line of startup.split('\n').filter(s => /^(run |network create )/.test(s))) {
      assert.ok(line.includes('--label ' + label));
      if (line.startsWith('run ')) assert.ok(line.includes('--rm'));
    }
    const calls = await until('network rm ' + network);
    assert.ok(calls.includes('rm -f -v ' + id));
    for (const line of calls.split('\n').filter(s => /^(ps |network ls )/.test(s))) {
      assert.ok(line.includes('--filter label=io.graylum.') && line.endsWith('=' + label.split('=')[1]));
    }
  });
}

for (const [name, args] of [['shared simulation', sim('disposable:false')], ['caller-owned limiter', limiter("ownerId:'external'")]]) {
  test(name + ' stays under caller control', async t => {
    const { startup } = await launch(t, args);
    assert.doesNotMatch(startup, /io\.graylum\.test-run=|--rm/);
    if (name.includes('limiter')) assert.match(startup, /io\.graylum\.local-rate-limit=external/);
  });
}
