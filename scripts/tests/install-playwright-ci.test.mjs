/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aptTransfer, install, stopTransport, transferWatch } from '../install-playwright-ci.mjs';

test('only HTTP methods of the current installer qualify, and package installation is left alone', () => {
  const tree = '10 1 pnpm\n11 10 node\n12 11 sudo\n13 12 sh\n14 13 apt-get\n15 14 https\n90 1 apt-get\n91 90 http';
  assert.equal(aptTransfer(tree, 10), 14);
  assert.equal(aptTransfer(tree.replace('15 14 https', '15 14 store'), 10), null);
  assert.equal(aptTransfer(tree + '\n16 14 dpkg', 10), null);
  assert.equal(aptTransfer(tree + '\n16 14 sh\n17 16 dpkg-deb', 10), null);
  assert.equal(aptTransfer(tree, 20), null);
});

test('stalled and both historical slow rates trigger only after a continuous window', () => {
  for (const rate of [35_300, 87_600]) {
    const watch = transferWatch();
    assert.equal(watch(1, 0, 0), false);
    assert.equal(watch(1, 89 * rate, 89_000), false);
    assert.equal(watch(1, 90 * rate, 90_000), true);
  }
});

test('a silent download stops before the native APT network timeout, including after a fast burst', () => {
  const watch = transferWatch();
  watch(1, 0, 0);
  watch(1, 2_000_000, 5000);
  assert.equal(watch(1, 2_000_000, 24_000), false);
  assert.equal(watch(1, 2_000_000, 25_000), true);
});

test('healthy long downloads, new apt processes and the dpkg interval do not trigger', () => {
  const watch = transferWatch();
  assert.equal(watch(10, 0, 0), false);
  for (const sec of [90, 180, 270]) assert.equal(watch(10, sec * 140_000, sec * 1000), false);
  assert.equal(watch(null, 0, 500_000), false);
  assert.equal(watch(10, 40_000_000, 505_000), false);
  assert.equal(watch(20, 40_000_001, 590_000), false);
});

test('only interrupted APT retries, and a working slow second download gets to finish', async () => {
  const ok = { code: 0, interrupted: false };
  const fail = { code: 7, interrupted: false };
  const stuck = { code: 1, interrupted: true };
  for (const [outcomes, expected, phases] of [
    [[ok, ok], 0, ['apt', 'browser']],
    [[fail], 7, ['apt']],
    [[ok, fail], 7, ['apt', 'browser']],
    [[stuck, ok, ok], 0, ['apt', 'apt', 'browser']],
    [[stuck, fail], 7, ['apt', 'apt']],
    [[{ ...stuck, code: 0 }, ok, ok], 0, ['apt', 'apt', 'browser']],
  ]) {
    const calls = [];
    assert.equal(await install(async (args, observe) => {
      const phase = args[0] === 'install-deps' ? 'apt' : 'browser';
      assert.equal(observe, calls.length === 0);
      calls.push(phase);
      assert.deepEqual(args, phase === 'apt' ? ['install-deps', 'chromium'] : ['install', '--only-shell', 'chromium']);
      return outcomes[calls.length - 1];
    }), expected);
    assert.deepEqual(calls, phases);
  }
});


// A real APT transport against an isolated loopback repository. The server holds
// the first request open. All apt config, state and indexes are test-local.
test('Linux detects and interrupts a real stalled APT acquisition', { skip: process.platform !== 'linux' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'graylum-apt-'));
  const server = createServer();
  let child;
  let timer;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    for (const dir of ['apt.conf.d', 'sources.list.d', 'lists/partial', 'cache']) {
      await mkdir(join(root, dir), { recursive: true });
    }
    await writeFile(join(root, 'sources.list'), `deb http://127.0.0.1:${server.address().port}/ test main\n`);
    const config = join(root, 'apt.conf');
    await writeFile(config, [
      `Dir::Etc "${root}";`, `Dir::Etc::main "/dev/null";`, `Dir::State "${root}";`,
      `Dir::State::lists "${root}/lists";`, `Dir::Cache "${root}/cache";`, `Dir::Log "${root}";`,
      'Acquire::http::Proxy::127.0.0.1 "DIRECT";', 'Acquire::Retries "0";', 'APT::Update::Error-Mode "any";',
    ].join('\n'));
    const request = once(server, 'request');
    child = spawn('apt-get', ['update'], {
      env: { PATH: process.env.PATH, LC_ALL: 'C', APT_CONFIG: config }, stdio: 'ignore',
    });
    const done = once(child, 'exit');
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('APT loopback test timed out')), 15_000);
    });
    await Promise.race([request, done.then(() => { throw new Error('APT exited before the test request'); }), timeout]);
    const ps = execFileSync('ps', ['-eo', 'pid=,ppid=,comm='], { encoding: 'utf8' });
    assert.equal(aptTransfer(ps, child.pid), child.pid);
    assert.equal(stopTransport(child.pid, false), true);
    const [code, signal] = await Promise.race([done, timeout]);
    assert.notEqual(code, 0);
    assert.equal(signal, null, 'the apt-get parent must return normally');
  } finally {
    clearTimeout(timer);
    child?.kill();
    server.closeAllConnections();
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
