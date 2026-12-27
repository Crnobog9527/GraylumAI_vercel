/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useRef, useState } from 'react';
import { firstOpenWeek, goalsAcceptInput, type GrowthSummary } from '@repo/api/src/shared/growth';
import { trpc } from '@/trpc/client';
import { PLATFORMS } from '../platforms';
import s from '../position-start/position.module.css';

type Summary = Pick<GrowthSummary, 'businessId' | 'goals' | 'stage' | 'today'>;

// Preserve every week (including closed weeks). Only goals tied to an older version need a new revision.
export function reconfirmCommand(facts: Summary, positioningVersionId: string, requestId: string) {
  const { businessId, stage } = facts;
  const goals = facts.goals.filter(g => g.positioningVersionId !== positioningVersionId);
  if (!stage || !goals.length || firstOpenWeek(stage.startsOn, facts.today) > 4) return null;
  return goalsAcceptInput.parse({
    businessId, requestId,
    stage: { number: stage.number, startsOn: stage.startsOn, timeZone: stage.timeZone, expectedRevision: stage.revision },
    goals: goals.map(({ platform, weeks, version }) => ({
      platform, weeks, expectedVersion: version, positioningVersionId, source: 'revision',
    })),
  });
}

export function Reconfirm({ facts, version, busy }: { facts: Summary; version: string; busy: boolean }) {
  const save = trpc.growth.acceptGoals.useMutation({ retry: false });
  const utils = trpc.useUtils();
  const [error, setError] = useState('');
  const pending = useRef<ReturnType<typeof reconfirmCommand>>(null);
  const lock = useRef(false);
  if (!facts.stage || firstOpenWeek(facts.stage.startsOn, facts.today) > 4) return <p>本阶段已结束，请回到目标页查看。</p>;
  const confirm = async () => {
    if (lock.current || busy) return;
    lock.current = true;
    setError('');
    try {
      const command = pending.current ?? reconfirmCommand(facts, version, crypto.randomUUID());
      if (!command) return;
      pending.current = command;
      await save.mutateAsync(command);
      await utils.growth.summary.invalidate({ businessId: facts.businessId });
    } catch (cause) {
      const refused = cause instanceof Error &&
        /^GROWTH_(MEMBERSHIP_REQUIRED|POSITIONING_REQUIRED|NOT_FOUND|OFF|VERSION_CONFLICT|STAGE_ENDED)$/.test(cause.message);
      setError(refused ? '账号、定位或目标已变化，请刷新核对。' : '暂时无法核对结果。再点一次会核对同一笔请求。');
    } finally { lock.current = false; }
  };
  return <section>
    <h3>定位定稿已更新</h3>
    <p>以下目标仍关联旧定位。确认后按新定位继续，原来的每周目标、计划和作品都保留。</p>
    {facts.goals.filter(g => g.positioningVersionId !== version).map(({ platform, weeks }) =>
      <p key={platform}>{PLATFORMS[platform].name} · 每周{PLATFORMS[platform].reach === 'views' ? '播放' : '展示'}目标
        {weeks.map(n => n.toLocaleString('zh-CN')).join(' / ')}</p>)}
    {error && <p role="alert">{error}</p>}
    <button type="button" className={s.primary} disabled={busy || save.isPending} onClick={confirm}>
      {save.isPending ? '确认中…' : '重新确认目标'}
    </button>
  </section>;
}
