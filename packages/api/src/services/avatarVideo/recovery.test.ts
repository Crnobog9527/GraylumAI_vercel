/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createHmac } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { estimate } from './estimate';
import { simulationRecovery } from './recovery';

const quote = estimate({ script: '测试模拟', quality: 'turbo' });
const event = (id: string) => Buffer.from(JSON.stringify({
  event_type: 'avatar_video.fail', event_data: { video_id: id, duration: 999, video_url: 'https://invalid.example' },
}));
const sign = (bytes: Buffer) => createHmac('sha256', 'fixture').update(bytes).digest('hex');
const raw = event('known');

it('ignores invalid or unrelated callbacks without fetching anything', async () => {
  const collect = vi.fn();
  const job = simulationRecovery({ videoId: 'known', startedAt: Date.now(), quote, collect });
  expect(await job.notify(raw, null, 'fixture')).toBeNull();
  expect(await job.notify(raw, sign(raw), 'different')).toBeNull();
  expect(await job.notify(event('other'), sign(event('other')), 'fixture')).toBeNull();
  expect(collect).not.toHaveBeenCalled();
});

it('checks the stored video once across duplicate notifications and timer, ignores event status, cost and URL', async () => {
  const collect = vi.fn().mockResolvedValue({ status: 'completed', seconds: 2, path: 'result' });
  const job = simulationRecovery({ videoId: 'known', startedAt: Date.now(), quote, collect });
  const notify = () => job.notify(raw, sign(raw), 'fixture');
  for (const result of await Promise.all([notify(), job.poll(), notify()])) {
    expect(result).toMatchObject({ action: 'settle', credits: 30 });
  }
  await notify();
  expect(collect).toHaveBeenCalledTimes(1);
});

it('only refunds a confirmed failure and lets pending or failed transfers resume', async () => {
  const collect = vi.fn().mockRejectedValueOnce(new Error('transfer')).mockResolvedValueOnce({ status: 'processing' })
    .mockResolvedValueOnce({ status: 'failed' });
  const job = simulationRecovery({ videoId: 'known', startedAt: Date.now(), quote, collect });
  expect(await job.poll()).toMatchObject({ action: 'wait', held: 15 });
  expect(await job.poll()).toMatchObject({ action: 'wait', held: 15 });
  expect(await job.poll()).toMatchObject({ action: 'refund', release: 15 });
  expect(await job.poll()).toMatchObject({ action: 'refund' });
  expect(collect).toHaveBeenCalledTimes(3);
});

it('stops automatic polling after an unresolved day and keeps the simulated hold', async () => {
  const collect = vi.fn().mockRejectedValue(new Error('timeout'));
  const job = simulationRecovery({ videoId: 'known', startedAt: Date.now() - 86400000, quote, collect });
  expect(await job.poll()).toEqual({ action: 'manual', held: 15 });
  await job.notify(raw, sign(raw), 'fixture');
  expect(collect).toHaveBeenCalledTimes(1);
});
