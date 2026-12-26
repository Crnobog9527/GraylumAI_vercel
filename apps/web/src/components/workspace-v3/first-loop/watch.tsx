/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { GrowthPublication, VideoWatchAttempt } from '@repo/api/src/shared/growth';

// Never manufacture a real 'watched' receipt. Success here is a fixture only.
export type TrialWatch = Omit<VideoWatchAttempt, 'state'> & {
  state: 'failed' | 'simulated'; simulated: true; contentVersionId: string;
};

export function trialWatch(publication: GrowthPublication, asset: { id: string; contentVersionId: string; seconds: number },
  previous: TrialWatch | null, requestId: string, now: string): TrialWatch {
  if (!publication.simulated || publication.state !== 'published' || !asset.id
    || publication.contentVersionId !== asset.contentVersionId || !Number.isFinite(asset.seconds) || asset.seconds <= 0) {
    throw new Error('UNAVAILABLE_VIDEO');
  }
  if (previous && (previous.publicationId !== publication.id || previous.assetId !== asset.id
    || previous.contentVersionId !== publication.contentVersionId)) throw new Error('REVIEW_CHANGED');
  if (previous && (previous.requestId === requestId || previous.state === 'simulated')) return previous;
  return {
    id: crypto.randomUUID(), requestId, assetId: asset.id, contentVersionId: asset.contentVersionId,
    publicationId: publication.id, simulated: true, quotedCredits: 0, chargedCredits: 0, confirmedAt: now,
    state: previous ? 'simulated' : 'failed', watchedSeconds: previous ? asset.seconds : null,
    failureCode: previous ? null : 'SIMULATED_TIMEOUT',
  };
}

export function ReviewStep({ watch, onWatch }: { watch: TrialWatch | null; onWatch: () => void }) {
  return <section>
    <h2>Instagram 复盘</h2>
    {!watch && <p>仅模拟查看已发版成片，不上传给模型，不扣积分。</p>}
    {watch?.state === 'failed' && <p role="alert">模拟观看超时，未看成片。暂不判断视频内容。</p>}
    {watch?.state === 'simulated' ? <>
      <p>模拟观看成功 · {Math.ceil(watch.watchedSeconds ?? 0)} 秒 · 未调用真实模型</p>
      <p>只有一条模拟样本，无法判断开头对播放的影响。下一条只试一种改法，效果待验证。</p>
    </> : <button onClick={onWatch}>{watch ? '重试模拟观看' : '开始模拟复盘'}</button>}
  </section>;
}
