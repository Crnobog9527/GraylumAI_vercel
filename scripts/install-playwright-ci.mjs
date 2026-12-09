/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const windowMs = 90_000;
const minBytesPerSecond = 128 * 1024;

// ps returns only process identities, never command arguments or environments.
export function aptTransfer(ps, installer) {
  const processes = new Map();
  for (const line of ps.trim().split('\n')) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s*$/);
    if (match) processes.set(Number(match[1]), { parent: Number(match[2]), name: match[3] });
  }
  const below = (pid, ancestor) => {
    while (pid && pid !== ancestor) pid = processes.get(pid)?.parent;
    return pid === ancestor;
  };
  for (const [pid, p] of processes) {
    if (p.name !== 'apt-get' || !below(pid, installer)) continue;
    const descendants = [...processes.entries()].filter(([id]) => below(id, pid));
    if (descendants.some(([, child]) => /^dpkg(?:$|-)/.test(child.name))) continue;
    if (descendants.some(([, child]) => child.parent === pid && /^(http|https)$/.test(child.name))) return pid;
  }
  return null;
}

// Receive bytes across the whole dedicated runner are an upper bound on APT's
// traffic. An unrelated fast transfer can only postpone a retry.
function receivedBytes() {
  return readFileSync('/proc/net/dev', 'utf8').split('\n').reduce((sum, line) => {
    const match = line.match(/^\s*[^:]+:\s*(\d+)/);
    return sum + (match ? Number(match[1]) : 0);
  }, 0);
}

export function transferWatch() {
  let start;
  return (pid, bytes, now) => {
    if (!pid || start?.pid !== pid || bytes < start.bytes) {
      start = pid ? { pid, bytes, now } : undefined;
      return false;
    }
    const elapsed = now - start.now;
    if (elapsed < windowMs) return false;
    const slow = (bytes - start.bytes) * 1000 < elapsed * minBytesPerSecond;
    start = { pid, bytes, now };
    return slow;
  };
}

export function stopTransport(pid, privileged = true) {
  // pkill checks the parent and executable name again, after the ps snapshot.
  const args = ['-TERM', '-P', String(pid), '-x', 'http|https'];
  const result = privileged ? spawnSync('sudo', ['-n', 'pkill', ...args]) : spawnSync('pkill', args);
  if (result.status === 1) return false; // Download ended between ps and pkill.
  if (result.error || result.status !== 0) throw result.error ?? new Error('Cannot stop the stalled APT transport');
  return true;
}

function run(args, observe) {
  return new Promise((resolve, reject) => {
    const child = spawn('pnpm', ['exec', 'playwright', ...args], { cwd: 'apps/web', stdio: 'inherit' });
    const watch = transferWatch();
    let interrupted = false;
    let monitorError;
    const timer = observe && setInterval(() => {
      if (interrupted || monitorError) return;
      try {
        const ps = execFileSync('ps', ['-eo', 'pid=,ppid=,comm='], { encoding: 'utf8' });
        const pid = aptTransfer(ps, child.pid);
        if (!watch(pid, pid ? receivedBytes() : 0, performance.now())) return;
        if (!stopTransport(pid)) return;
        console.error('APT transfer stayed below 128 KiB/s for 90 seconds; stopped its HTTP transport.');
        interrupted = true;
      } catch (error) {
        monitorError = error;
      }
    }, 5000);
    child.on('error', error => { clearInterval(timer); reject(error); });
    child.on('exit', code => {
      clearInterval(timer);
      if (monitorError) reject(monitorError);
      else resolve({ code: code ?? 1, interrupted });
    });
  });
}

export async function install(execute = run) {
  // A slow but working mirror can still finish. On the retry let APT return its
  // real result under the existing job timeout, even if the link stays slow.
  for (let attempt = 1; attempt <= 2; attempt++) {
    const result = await execute(['install-deps', 'chromium'], attempt === 1);
    if (!result.interrupted) {
      if (result.code !== 0) return result.code;
      return (await execute(['install', '--only-shell', 'chromium'], false)).code;
    }
    if (attempt === 1) console.error('Retrying Playwright system dependencies once.');
  }
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await install();
