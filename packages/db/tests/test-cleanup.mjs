/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';

// A detached child sees IPC disconnect even on SIGKILL. Never scan by name or age.
export function guardTestRun(endpoint) {
  const owner = randomUUID();
  const child = fork(new URL('./test-cleanup-worker.mjs', import.meta.url), [owner, endpoint ?? ''], {
    detached: true, execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    env: endpoint ? { PATH: process.env.PATH, HOME: process.env.HOME } : process.env,
  });
  child.unref();
  child.channel.unref();
  return {
    owner, labels: ['--label', 'io.graylum.test-run=' + owner],
    watchApp: (pid, port) => child.send({ pid, port }),
    done: () => { if (child.connected) child.send({ done: true }); },
  };
}
