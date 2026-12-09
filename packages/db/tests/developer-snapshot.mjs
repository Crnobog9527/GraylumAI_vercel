// Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
// One prepared image per local account/daemon. Only its originating worktree may reuse it.
// A held SQLite write transaction is a process-scoped lease (also released by the OS on a crash).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { POSTGRES_IMAGE } from './v3/images.mjs';

const root = resolve(import.meta.dirname, '../../..');
const builder = 'packages/db/tests/runtime-view-perf/local-db.mjs';
const slot = 'graylum-developer-db:' + createHash('sha256').update(homedir()).digest('hex').slice(0, 32);

function dockerClient() {
  const run = args => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: process.env.HOME } }).trim();
  const endpoint = run(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
  if (!/^unix:\/\/\/[^\r\n]+$/.test(endpoint)) throw new Error('Only a local Docker socket is allowed');
  return args => run(['--host', endpoint, ...args]);
}

// Hash the exact bytes used to prepare a cold image. Copy only build inputs, including dirty and
// untracked migration SQL. The frozen tree also prevents publication under a key for different bytes.
export function snapshotInputs(baseImage, copyTo, source = root) {
  const paths = [builder, 'packages/db/tests/developer-snapshot.mjs', 'packages/db/tests/content-erasure/tail-replay.mjs', 'packages/db/tests/content-erasure/md5-chain.mjs',
    'packages/db/tests/v3/images.mjs', 'packages/db/tests/baseline/build-from-files.mjs', 'packages/db/tests/baseline/file-rules.mjs',
    'packages/db/tests/baseline/platform-local.sql', 'packages/db/tests/baseline/pg_cron_stub.sql'];
  for (const dir of ['packages/db/baseline', 'packages/db/baseline/bridges', 'packages/db/migrations']) {
    for (const name of readdirSync(join(source, dir))) if (name.endsWith('.sql')) paths.push(dir + '/' + name);
    if (copyTo) mkdirSync(join(copyTo, dir), { recursive: true });
  }
  const hash = createHash('sha256').update(JSON.stringify([2, process.version, process.platform, process.arch, baseImage]));
  for (const path of paths.sort()) {
    const from = join(source, path);
    if (!lstatSync(from).isFile()) throw new Error('Snapshot input must be a regular file: ' + path);
    const bytes = readFileSync(from);
    hash.update(JSON.stringify([path, bytes.length])).update(bytes);
    if (copyTo) {
      const to = join(copyTo, path);
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, bytes);
    }
  }
  return hash.digest('hex');
}

function imageId(docker) {
  try { return docker(['image', 'inspect', '--format', '{{.Id}}', slot]); }
  catch (error) {
    if (/no such (image|object)/i.test(String(error.stderr))) return null;
    throw error;
  }
}

export async function developerSnapshot({ clear = false } = {}) {
  if (process.env.CI || process.env.GITHUB_ACTIONS) throw new Error('Developer database cache is local only');
  const dir = join(homedir(), '.cache', 'graylum', 'developer-db-v1');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dir, 'cache.sqlite'));
  try {
    db.exec('BEGIN IMMEDIATE');
    db.exec('CREATE TABLE IF NOT EXISTS image (slot INTEGER PRIMARY KEY CHECK(slot = 1), workspace TEXT, key TEXT, id TEXT, report TEXT)');
    const saved = db.prepare('SELECT workspace, key, id, report FROM image WHERE slot = 1').get();
    const docker = dockerClient();
    const existing = imageId(docker);
    if (clear) {
      if (!saved || saved.workspace === root) {
        if (existing) docker(['image', 'rm', slot]);
        db.exec('DELETE FROM image');
      }
      db.exec('COMMIT');
      db.close();
      return;
    }
    const base = docker(['image', 'inspect', '--format', '{{.Id}}', POSTGRES_IMAGE]);
    const key = snapshotInputs(base);
    let id = existing;
    let build;
    if (saved?.workspace === root && saved.key === key && existing && existing === saved.id) {
      try { build = JSON.parse(saved.report); } catch { /* rebuild invalid metadata */ }
    }
    if (!(build?.failed === null && Number.isInteger(build.steps) && build.steps > 0 && build.steps === build.passed)) {
      const copy = mkdtempSync(join(tmpdir(), 'graylum-db-inputs-'));
      let fresh;
      try {
        if (snapshotInputs(base, copy) !== key) throw new Error('Database inputs changed during preparation');
        const { buildSnapshot } = await import(pathToFileURL(join(copy, builder)).href);
        fresh = await buildSnapshot();
        if (snapshotInputs(base) !== key) throw new Error('Database inputs changed during preparation');
        if (existing) docker(['image', 'rm', slot]);
        docker(['image', 'tag', fresh.image, slot]);
        id = imageId(docker);
        build = fresh.build;
        db.prepare('INSERT OR REPLACE INTO image VALUES (1, ?, ?, ?, ?)').run(root, key, id, JSON.stringify(build));
      } finally {
        try { fresh?.remove(); } finally { rmSync(copy, { recursive: true, force: true }); }
      }
      console.log('Developer database image prepared');
    } else {
      console.log('Developer database image reused');
    }
    // Keep the slot stable until all suite processes have opened their isolated containers. A
    // simultaneous invocation falls back to its ordinary disposable database instead of waiting.
    return { image: id, build, remove: (failed = false) => {
      try {
        if (failed) db.exec('DELETE FROM image');
        db.exec('COMMIT');
      } finally { db.close(); }
    } };
  } catch (error) {
    db.close();
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3 || process.argv[2] !== '--clear') throw new Error('Usage: pnpm db:local:clear');
  await developerSnapshot({ clear: true });
}
