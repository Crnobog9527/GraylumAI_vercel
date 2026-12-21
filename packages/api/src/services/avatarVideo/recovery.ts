/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { previewOutcome, type estimate } from './estimate';
import { verifiedVideo, type collect } from './workflow';

type Result = Awaited<ReturnType<typeof collect>>;
type Decision = ReturnType<typeof previewOutcome>;
type Job = {
  videoId: string;
  startedAt: number;
  quote: ReturnType<typeof estimate>;
  collect: () => Promise<Result>;
};

// One simulation job, shared by its notification and timer. Neither path can dispatch or charge.
// Durable cross-process ownership must be established by the caller before using this with stored jobs.
export function simulationRecovery(job: Job) {
  let terminal: Decision | undefined;
  let active: Promise<Decision> | undefined;

  async function inspect() {
    let result: Result | { status: 'unknown' };
    try {
      result = await job.collect();
    } catch {
      // No response, invalid response or incomplete transfer is not a confirmed provider failure.
      result = { status: 'unknown' };
    }
    const decision = previewOutcome(job.quote, result, Date.now() - job.startedAt);
    if (decision.action !== 'wait') terminal = decision;
    return decision;
  }

  function poll() {
    if (terminal) return Promise.resolve(terminal);
    active ??= inspect().finally(() => { active = undefined; });
    return active;
  }

  return {
    poll,
    async notify(raw: Uint8Array, signature: string | null, secret: string) {
      if (verifiedVideo(raw, signature, secret) !== job.videoId) return null;
      return poll();
    },
  };
}
