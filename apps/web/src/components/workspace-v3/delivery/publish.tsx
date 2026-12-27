/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useRef, useState } from 'react';
import { trpc } from '@/trpc/client';
import type { LoopPageProps } from '../loop-page';
import { PlatformIcon } from '../platform-icon';
import { PLATFORMS } from '../platforms';
import type { PlatformId } from '../workspace-types';
import type { Slot } from './plan';
import s from './delivery.module.css';

type Version = {
  id: string; kind: string; version: number; status: string;
  body: string | null; contentAvailable: boolean; sourceAvailable: boolean;
};
type Item = {
  workItemId: string; contentType: string; deleted: boolean; archived: boolean;
  sourceAvailable: boolean; content: Version[];
};
type Business = { businessId: string; accounts: { items: Item[] }[] };

export function manuscript(businesses: Business[], businessId: string, workItemId: string) {
  const item = businesses.find(b => b.businessId === businessId)?.accounts
    .flatMap(a => a.items).find(i => i.workItemId === workItemId);
  if (!item?.sourceAvailable || item.archived || item.deleted) return null;
  const kind = item.contentType === 'video' ? 'script' : 'brief';
  const version = item.content.filter(v => v.kind === kind).sort((a, b) => b.version - a.version)[0];
  return version?.status === 'final' && version.contentAvailable && version.sourceAvailable
    && version.body?.trim() ? version : null;
}

type Props = LoopPageProps & { slot: Slot; workItemId: string };

export function PublishPanel(props: Props) {
  const { view, facts, slot, workItemId, open } = props;
  const scope = view.platform;
  const targets = slot.platforms.filter(p => scope === 'all' || p === scope);
  const [selected, select] = useState(targets[0]);
  const platform = selected && targets.includes(selected) ? selected : targets[0];
  const utils = trpc.useUtils();
  if (!platform || slot.state !== 'taken') return <p>当前安排有变化，请重新选择。</p>;
  const receipts = facts.publications.filter(p => p.workItemId === workItemId && p.platform === platform);
  const done = receipts.some(p => p.state === 'published' && p.simulated);
  const occupied = receipts.some(p => p.state === 'pending' || p.state === 'unknown' || p.state === 'published');
  return <>
    <div className={s.row}>
      {targets.map(p => <button type="button" key={p} aria-pressed={platform === p} onClick={() => select(p)}>
        <PlatformIcon platform={p} />{PLATFORMS[p].name}</button>)}
    </div>
    {done ? <div className={s.row}>
      <p role="status">模拟成功 · 没有发到平台，不计入实绩。</p>
      <button type="button" className={s.main} onClick={() => open('review', slot.id)}>看复盘</button>
    </div> : occupied ? <div className={s.row}>
      <p>已有发布记录或正在等待回执，暂不重复提交。</p>
      <button type="button" onClick={() => void utils.growth.summary.invalidate({ businessId: facts.businessId })}>刷新结果</button>
    </div> : <Preview key={workItemId + platform} {...props} platform={platform} />}
  </>;
}

const fresh = { refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false, gcTime: 0 } as const;

function Preview({ facts, workItemId, slot, platform, open }: Props & { platform: PlatformId }) {
  const { businessId } = facts;
  const source = trpc.opc.library.useQuery({ search: '', from: null, to: null }, fresh);
  const saved = trpc.growth.workCopy.useQuery({ businessId, workItemId }, fresh);
  if (source.isError || saved.isError) return <div className={s.row}>
    <p role="alert">没能读取保存的版本。</p>
    <button type="button" onClick={() => {
      void source.refetch();
      void saved.refetch();
    }}>重新读取</button>
  </div>;
  if (!source.isFetchedAfterMount || !saved.isFetchedAfterMount) return <p role="status">核对已保存的版本…</p>;
  const body = manuscript(source.data?.businesses ?? [], businessId, workItemId);
  const copy = saved.data?.copy;
  const edit = <button type="button" onClick={() => open('works', slot.id)}>回到画布编辑</button>;
  if (!body || !copy?.title) return <div className={s.row}>
    <p>请先在画布保存正文和标题，再来预览。</p>{edit}
  </div>;
  return <>
    <div className={s.preview}>
      <div><small>正文 · 第 {body.version} 版</small><p>{body.body}</p></div>
      <div><small>标题和简介 · 第 {copy.version} 版</small><h3>{copy.title}</h3><p>{copy.description || '未填写简介'}</p></div>
    </div>
    <div className={s.row}>
      {edit}
      <Confirm key={body.id + copy.id} input={{
        businessId, workItemId, slotId: slot.id, platform, contentVersionId: body.id, copyVersionId: copy.id,
      }} />
    </div>
  </>;
}

type PreviewInput = {
  businessId: string; workItemId: string; platform: PlatformId; slotId: string;
  copyVersionId: string; contentVersionId: string;
};

function Confirm({ input }: { input: PreviewInput }) {
  const utils = trpc.useUtils();
  const simulate = trpc.growth.simulatePublication.useMutation({ retry: false });
  const [step, setStep] = useState<'ready' | 'confirm' | 'checking' | 'uncertain'>('ready');
  const pending = useRef(false);
  const key = useRef<string | null>(null);
  const submit = async () => {
    if (pending.current) return;
    pending.current = true;
    setStep('checking');
    try {
      key.current ??= crypto.randomUUID();
      await simulate.mutateAsync({ ...input, requestId: key.current });
    } catch {
      // The server may have finished. Always re-read before offering a replay of the same request.
    } finally {
      await utils.growth.summary.invalidate({ businessId: input.businessId }).catch(() => {});
      setStep('uncertain');
      pending.current = false;
    }
  };
  if (step === 'ready') return <button className={s.main} type="button" onClick={() => setStep('confirm')}>预览模拟发布</button>;
  if (step === 'checking') return <p role="status">正在核对模拟发布记录…</p>;
  if (step === 'uncertain') return <>
    <p role="alert">模拟结果尚未确认。请核对会员、平台和稿件版本。</p>
    <button type="button" onClick={submit}>重试同一次模拟</button>
  </>;
  return <>
    <p>仅模拟向 {PLATFORMS[input.platform].name} 发布上面的版本。不会发到平台，不扣积分。</p>
    <button type="button" onClick={() => setStep('ready')}>取消</button>
    <button className={s.main} type="button" onClick={submit}>确认模拟发布</button>
  </>;
}
