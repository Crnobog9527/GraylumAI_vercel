/* Copyright (c) 2027 Grayscale Luminary LLC. All rights reserved. */
import { cpus, loadavg } from 'node:os';
import { performance } from 'node:perf_hooks';

function optional(read) {
  try { return read(); } catch { return null; }
}

function counters(db) {
  for (const path of ['/sys/fs/cgroup/cpu.stat', '/sys/fs/cgroup/cpu/cpu.stat']) {
    const raw = optional(() => db.exec(['cat', path]));
    if (!raw) continue;
    const count = /^nr_throttled (\d+)$/m.exec(raw);
    const time = /^(throttled_usec|throttled_time) (\d+)$/m.exec(raw);
    if (count && time) return {
      count: Number(count[1]),
      us: Number(time[2]) / (time[1] === 'throttled_time' ? 1000 : 1),
    };
  }
  return null;
}

function report(phase, fields) {
  optional(() => console.log('Turn budget host ' + JSON.stringify({ phase, ...fields })));
}

// Only bracket the whole scenario loop. Docker calls never run inside a timed sample.
export function startHostStats(db) {
  const started = performance.now();
  const cpu = optional(() => {
    const cores = cpus();
    return { model: cores[0].model, logicalCpus: cores.length };
  });
  const before = counters(db);
  report('before', { cpu, loadAvg: optional(loadavg), throttlingAvailable: !!before });
  const ready = performance.now();
  return () => {
    const finished = performance.now();
    const after = counters(db);
    const throttling = before && after && after.count >= before.count && after.us >= before.us
      ? { count: after.count - before.count, us: Math.round(after.us - before.us) } : null;
    report('after', { loadAvg: optional(loadavg), throttlingDelta: throttling,
      scenariosMs: Math.round(finished - ready),
      collectionMs: Math.round(ready - started + performance.now() - finished) });
  };
}

export function reportStepTime() {
  report('exit', { stepMs: Math.round(performance.now()) });
}
