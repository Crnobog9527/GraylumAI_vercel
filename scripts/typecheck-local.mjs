// Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
// Same package scripts as CI. A private scratch file keeps an interrupted or concurrent compiler
// from partially overwriting the last successful incremental state.
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const projects = { web: 'apps/web', '@repo/api': 'packages/api' };
const args = process.argv.slice(2);
if (process.env.CI || process.env.GITHUB_ACTIONS || args.some(arg => !Object.hasOwn(projects, arg))) {
  throw new Error('Usage on a developer machine: pnpm typecheck:local [web] [@repo/api]');
}
const cache = resolve(root, '.turbo/local-typecheck');
mkdirSync(cache, { recursive: true });
for (const name of new Set(args.length ? args : Object.keys(projects))) {
  const project = projects[name];
  if (name === 'web') {
    // next typegen + tsc already use the workspace's native incremental cache.
    const result = spawnSync('pnpm', ['--filter', name, 'typecheck'], { cwd: root, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exitCode = result.status ?? 1;
    continue;
  }
  const hash = createHash('sha256').update(process.version);
  for (const file of ['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'packages/tsconfig/base.json', project + '/package.json', project + '/tsconfig.json']) {
    hash.update(readFileSync(resolve(root, file)));
  }
  const key = hash.digest('hex');
  const info = resolve(cache, 'api.tsbuildinfo');
  const scratch = resolve(cache, 'api-' + randomUUID());
  try {
    // Store the content key and compiler state in one atomic envelope so two concurrent runs
    // on different dependency/configuration versions cannot publish each other's state.
    let previous;
    try { previous = JSON.parse(readFileSync(info, 'utf8')); } catch { /* empty or damaged cache */ }
    if (previous?.key === key && typeof previous.state === 'string') {
      writeFileSync(scratch, previous.state);
    }
    const result = spawnSync('pnpm', ['--filter', name, 'typecheck', '--incremental', '--tsBuildInfoFile', scratch],
      { cwd: root, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) { process.exitCode = result.status ?? 1; continue; }
    writeFileSync(scratch, JSON.stringify({ key, state: readFileSync(scratch, 'utf8') }));
    renameSync(scratch, info);
  } finally {
    rmSync(scratch, { force: true });
  }
}
