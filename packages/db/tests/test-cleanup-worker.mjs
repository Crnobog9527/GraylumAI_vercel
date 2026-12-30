/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const [owner, endpoint] = process.argv.slice(2);
const options = { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] };
const docker = (...args) => execFileSync('docker', [...(endpoint ? ['--host', endpoint] : []), ...args], options);
let app;
process.on('message', message => {
  if (message.done) process.exit(0);
  app = message;
});

async function stopApp({ pid, port }) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return;
  try {
    const command = execFileSync('ps', ['-p', String(pid), '-o', 'command='], options).trim();
    if (!command.includes('exec next ') || !command.endsWith('--hostname 127.0.0.1 --port ' + port)) return;
    process.kill(-pid, 'SIGTERM');
    // pnpm may exit first. Follow the verified process group only until it disappears.
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      await delay(250);
      process.kill(-pid, 0);
    }
    process.kill(-pid, 'SIGKILL');
  } catch { /* already gone */ }
}

function removeOwned(kind) {
  const args = kind === 'container' ? ['ps', '-aq', '--no-trunc'] : ['network', 'ls', '-q', '--no-trunc'];
  const ids = ['io.graylum.test-run', 'io.graylum.local-rate-limit'].flatMap(label =>
    docker(...args, '--filter', 'label=' + label + '=' + owner).split(/\s+/).filter(Boolean));
  if (!ids.length) return;
  if (!ids.every(id => /^[a-f0-9]{64}$/.test(id))) throw new Error('Invalid Docker ID');
  if (kind === 'container') docker('rm', '-f', '-v', ...ids);
  else docker('network', 'rm', ...ids);
}

process.once('disconnect', async () => {
  if (app) void stopApp(app);
  // A docker run already submitted to the daemon can finish after its caller dies.
  for (const wait of [250, 2000, 5000, 23000]) {
    await delay(wait);
    try {
      removeOwned('container');
      removeOwned('network');
    } catch {
      if (wait === 23000) console.error('Test resource cleanup failed for run', owner);
    }
  }
});
