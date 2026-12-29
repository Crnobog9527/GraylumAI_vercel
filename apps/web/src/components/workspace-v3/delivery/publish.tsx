/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useRef, useState } from 'react';
import { trpc } from '@/trpc/client';
import type { LoopPageProps } from '../loop-page';
import { PlatformIcon } from '../platform-icon';
import { PLATFORMS } from '../platforms';
import type { PlatformId } from '../workspace-types';
import { deliveryRows, priorityRow, type Slot } from './plan';
import { checkedWrite, type Outcome } from './write';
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
    && version.body?.trim() ? { ...version, contentType: item.contentType } : null;
}

type Props = LoopPageProps & { slot: Slot; workItemId: string };

export function PublishPanel(props: Props & { initialPlatform?: PlatformId }) {
  const { view, facts, slot, workItemId, open } = props;
  const { publicationId } = props;
  const targets = publicationId === undefined ? deliveryRows(facts, slot, view.platform)
    : deliveryRows({ publications: facts.publications.filter(p => p.id === publicationId) }, slot, view.platform)
      .filter(t => t.receipt);
  const [selected, select] = useState<PlatformId | undefined>(props.initialPlatform);
  const [preview, setPreview] = useState<(Snapshot & { priorId: string | undefined }) | null>(null);
  const [rejection, setRejection] = useState<string>();
  const current = targets.find(t => t.platform === selected) ?? priorityRow(targets);
  const utils = trpc.useUtils();
  if (publicationId !== undefined && !current) return <p role="alert">这条发布记录不可用。</p>;
  if (!current || slot.state !== 'taken') return <p>当前安排有变化，请重新选择。</p>;
  const { platform, status } = current;
  // Looking up a historical failure must not reopen submission over a newer receipt.
  const canPreview = status === '计划' || (status === '上次没成功' && (publicationId === undefined
    || deliveryRows(facts, slot, platform)[0]?.receipt?.id === publicationId));
  if (preview && canPreview && !props.readOnly && preview.input.platform === platform
    && preview.input.workItemId === workItemId && preview.priorId === current.receipt?.id) {
    return <Confirm preview={preview} cancel={message => {
      setPreview(null);
      setRejection(message);
    }} />;
  }
  return <>
    {publicationId && <small>今日任务对应回执 · 编号末八位 {publicationId.slice(-8)}
      {current.receipt?.publishedAt && ' · ' + new Date(current.receipt.publishedAt).toLocaleString('zh-CN')}</small>}
    <div className={s.results} aria-label="各平台的发布结果">
      {targets.map(row => <div className={s.row} key={row.platform}>
        {targets.length === 1 ? <strong className={s.platform}>
          <PlatformIcon platform={row.platform} />{PLATFORMS[row.platform].name}</strong>
          : <button type="button" aria-pressed={platform === row.platform}
            onClick={() => { setPreview(null); setRejection(undefined); select(row.platform); }}>
            <PlatformIcon platform={row.platform} />{PLATFORMS[row.platform].name}</button>}
        {row.status === '模拟成功' && row.receipt ? <>
          <span role="status">模拟成功 · 没有发到平台，不计入实绩。</span>
          <Receipt businessId={facts.businessId} publicationId={row.receipt.id} />
        </> : row.status === '结果待核' ? <>
          <span className={s.warning}>结果待核</span>
          <button type="button" onClick={() => void utils.growth.summary.invalidate({ businessId: facts.businessId })}>
            刷新结果</button>
        </> : <span className={row.status === '上次没成功' ? s.warning : undefined}>{row.status}</span>}
      </div>)}
    </div>
    {rejection && <p className={s.warning} role="alert">{rejection}</p>}
    {status === '模拟成功' && <div className={s.actions}>
      <button type="button" className={s.main} onClick={() => open('review', slot.id, platform, null, undefined, publicationId)}>看复盘</button>
    </div>}
    {canPreview && (props.readOnly ? <div className={s.row}>
      <p>尚未发布，订阅后可以模拟发布。</p>
      <button type="button" onClick={() => open('works', slot.id, platform)}>查看已存稿件</button>
    </div> : <Preview key={workItemId + platform} {...props} platform={platform}
      failed={!!rejection || status === '上次没成功'} show={value => { select(platform); setPreview({ ...value, priorId: current.receipt?.id }); }} />)}
  </>;
}

const fresh = { refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false, gcTime: 0 } as const;

/** A saved draft can change after publication. Only the receipt identifies the two versions that were confirmed. */
export function Receipt({ businessId, publicationId }: { businessId: string; publicationId: string }) {
  const receipt = trpc.growth.simulationReceipt.useQuery({ businessId, publicationId }, fresh);
  if (receipt.isError || (receipt.isFetchedAfterMount && !receipt.data)) return <div className={s.row}>
    <small role="alert">暂时无法核对原稿版本。</small>
    <button type="button" onClick={() => void receipt.refetch()}>重查回执</button>
  </div>;
  if (!receipt.isFetchedAfterMount || !receipt.data) return <small role="status">正在核对回执…</small>;
  return <small>模拟回执 · 正文第 {receipt.data.contentVersion} 版 · 标题和简介第 {receipt.data.copyVersion} 版</small>;
}

function Preview({ facts, workItemId, slot, platform, open, failed, show }: Props & {
  platform: PlatformId; failed: boolean; show: (value: Snapshot) => void;
}) {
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
  const kind = body?.contentType;
  const copy = saved.data?.copy;
  const edit = <button type="button" onClick={() => open('works', slot.id)}>回到画布编辑</button>;
  if (platform === 'youtube' && kind && kind !== 'video') return <div className={s.row}>
    <p role="alert">YouTube 需要视频作品，当前稿件不能模拟发布。</p>{edit}
  </div>;
  const form = kind === 'video' || platform === 'youtube' ? '视频脚本 · 未附成片' : kind === 'article' ? '文章' : kind === 'image_text' ? '图文' : null;
  const label = <strong>{PLATFORMS[platform].name}{form && ' · ' + form}</strong>;
  return <>
    {label}
    <ul className={s.checklist}>
      <li>{body ? '已保存正文 · 第 ' + body.version + ' 版' : platform === 'youtube' ? '缺少已保存的视频脚本' : '缺少已保存的正文'}</li>
      <li>{copy?.title?.trim() ? '已保存标题 · 第 ' + copy.version + ' 版' : '缺少已保存的标题'}</li>
      <li>{copy?.description?.trim() ? '已保存简介' : '未填写简介'}</li>
    </ul>
    <div className={s.actions}>
      {edit}
      {body && copy?.title?.trim() && <button className={s.main} type="button" onClick={() => show({
        input: { businessId, workItemId, slotId: slot.id, platform, contentVersionId: body.id, copyVersionId: copy.id },
        form, body: body.body, bodyVersion: body.version, title: copy.title, description: copy.description, copyVersion: copy.version,
      })}>
        {failed ? '重新预览' : '预览模拟发布'}
      </button>}
    </div>
  </>;
}

type Snapshot = {
  input: PreviewInput; form: string | null; body: string | null; bodyVersion: number;
  title: string; description: string | null; copyVersion: number;
};

type PreviewInput = {
  businessId: string; workItemId: string; platform: PlatformId; slotId: string;
  copyVersionId: string; contentVersionId: string;
};

function Confirm({ preview, cancel }: { preview: Snapshot; cancel: (message?: string) => void }) {
  const { input, form, body, bodyVersion, title, description, copyVersion } = preview;
  const utils = trpc.useUtils();
  const simulate = trpc.growth.simulatePublication.useMutation({ retry: false });
  const [step, setStep] = useState<'confirm' | 'checking' | Outcome['state']>('confirm');
  const pending = useRef(false);
  const key = useRef<string | null>(null);
  const submit = async () => {
    if (pending.current) return;
    pending.current = true;
    setStep('checking');
    key.current ??= crypto.randomUUID();
    const requestId = key.current;
    const result = await checkedWrite(
      () => simulate.mutateAsync({ ...input, requestId }),
      () => utils.growth.summary.invalidate({ businessId: input.businessId }), true,
    );
    pending.current = false;
    if (result.state === 'refused') cancel(result.message);
    else setStep(result.state);
  };
  if (step === 'checking') return <p role="status">正在核对模拟发布记录…</p>;
  if (step === 'confirmed') return <div className={s.row}>
    <p role="status">模拟发布已确认，刷新后查看回执。</p>
    <button type="button" onClick={() => void utils.growth.summary.invalidate({ businessId: input.businessId })}>刷新结果</button>
  </div>;
  if (step === 'uncertain') return <div className={s.results}>
    <p role="alert" className={s.warning}>结果待核 · 未收到明确回复，请刷新结果。</p>
    <div className={s.right}>
      <button type="button" onClick={() => void utils.growth.summary.invalidate({ businessId: input.businessId })}>刷新结果</button>
      <button type="button" onClick={submit}>重试同一次模拟</button>
    </div>
  </div>;
  return <>
    <strong className={s.notice}>模拟发布 · 不会发到平台，不扣积分</strong>
    <strong>{PLATFORMS[input.platform].name}{form && ' · ' + form}</strong>
    <div className={s.preview}>
      <div><small>正文 · 第 {bodyVersion} 版</small><p>{body}</p></div>
      <div><small>标题和简介 · 第 {copyVersion} 版</small><h3>{title}</h3><p>{description || '未填写简介'}</p></div>
    </div>
    <div className={s.actions}>
      <button type="button" onClick={() => cancel()}>返回修改</button>
      <button className={s.main} type="button" onClick={submit}>确认模拟发布</button>
    </div>
  </>;
}
