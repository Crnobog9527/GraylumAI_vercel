/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useState } from 'react';
import { mergePublicationState, publicationRecordInput, type GrowthPublication } from '@repo/api/src/shared/growth';

export type ReadyVideo = {
  script: { id: string; topic: string; title: string; cover: string; caption: string; text: string };
  asset: { id: string; contentVersionId: string; seconds: number };
};

export type Simulation = {
  publication: GrowthPublication;
  providerId: string;
  frozen: ReadyVideo;
  views: number | null;
  saves: number | null;
};

/** No social_publish_jobs entry. Nothing in this simulation can be picked up by a provider worker. */
export function confirmSimulation(ready: ReadyVideo, ids: {
  workItemId: string; requestId: string; businessId: string; jobId: string; publicationId: string;
}): Simulation {
  const { script, asset } = ready;
  if (!asset.id || asset.contentVersionId !== script.id || !Number.isFinite(asset.seconds) || asset.seconds <= 0
    || !script.text.trim() || !script.title.trim()) throw new Error('STALE_VIDEO');
  const job = publicationRecordInput.parse({
    businessId: ids.businessId, requestId: ids.requestId, source: 'job', jobId: ids.jobId, contentVersionId: script.id,
  });
  if (job.source !== 'job') throw new Error('INVALID_JOB');
  return {
    providerId: 'sim_' + job.jobId,
    frozen: { script: { ...script }, asset: { id: asset.id, contentVersionId: asset.contentVersionId, seconds: asset.seconds } },
    publication: {
      id: ids.publicationId, revision: 1, workItemId: ids.workItemId, platform: 'instagram', jobId: job.jobId,
      connectionId: null, simulated: true, source: 'job', contentVersionId: script.id, state: 'unknown',
      publishedAt: null, postId: null, url: null,
    },
    views: null, saves: null,
  };
}

export function mockReceipt(sim: Simulation, providerId: string, at: string, postId: string): Simulation {
  const pub = sim.publication;
  if (!pub.simulated || !pub.jobId || providerId !== sim.providerId || providerId !== 'sim_' + pub.jobId) {
    throw new Error('RECEIPT_MISMATCH');
  }
  if (pub.state === 'published') return sim;
  return { ...sim, publication: { ...pub, state: mergePublicationState(pub.state, 'published'),
    publishedAt: at, postId, revision: pub.revision + 1 } };
}

export function mockMetrics(sim: Simulation, postId: string): Simulation {
  if (!sim.publication.simulated || !postId || postId !== sim.publication.postId
    || sim.publication.state !== 'published') throw new Error('POST_MISMATCH');
  return { ...sim, views: 460, saves: null };
}

export function PublishStep({ ready, sim, goal, onConfirm, onReplay, onMetrics }: {
  ready: ReadyVideo | null; sim: Simulation | null; goal: number;
  onConfirm: () => void; onReplay: () => void; onMetrics: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  if (!sim && !ready) return null;
  if (!sim && ready) return <section>
    <h2>发布</h2>
    {!confirming ? <button onClick={() => setConfirming(true)}>预览模拟发布</button> : <>
      <p>Instagram · {ready.script.title} · {Math.ceil(ready.asset.seconds)} 秒</p>
      <p>将锁定当前稿子和自录成片。仅模拟，不会发到平台，不扣积分、不占发布额度。</p>
      <button onClick={onConfirm}>确认模拟发布</button> <button onClick={() => setConfirming(false)}>返回修改</button>
    </>}
  </section>;
  if (!sim) return null;
  const { publication, frozen, views, saves } = sim;
  return <section>
    <h2>Instagram 模拟发布</h2>
    <details><summary>查看锁定版 · {frozen.script.title}</summary>
      <p>封面 · {frozen.script.cover}</p><p>{frozen.script.caption}</p><pre>{frozen.script.text}</pre>
    </details>
    {publication.state === 'unknown' ? <p role="status">首个回执超时，正在自动核对。无需重复发布。</p> : <>
      <p>模拟成功 · 1 帖 · 不计入实绩</p>
      <button onClick={onReplay}>重放同一回执</button>
      {views === null ? <>
        <p>播放量等待回传，暂不可判。</p>
        <button onClick={onMetrics}>模拟数据回传</button>
      </> : <>
        <p>模拟播放 {views} · 收藏 {saves ?? '未提供'}</p>
        <progress value={Math.min(views, goal)} max={goal} aria-label="模拟首周播放进度" />
        <p>第 1 周目标 {goal.toLocaleString('en-US')} · {views >= goal ? '模拟达标' : '还差 ' + (goal - views)}</p>
      </>}
    </>}
  </section>;
}
