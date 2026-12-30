/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { AccountReads, useDelayedRefresh } from '../account-reads';
import { DayContext } from '../goal-canvas/today';
import { useContext, useRef, useState } from 'react';
import type { StartPreview, WorkStart } from '@repo/api/src/shared/growth';
import { trpc } from '@/trpc/client';
import { useWorkspaceHistory, workspaceHistory } from '../workspace-history';
import { PLATFORMS } from '../platforms';
import type { Slot } from '../delivery/plan';
import type { LoopPageProps } from '../loop-page';
import { forms, formats, modes, type CanvasIO, type Form, type Platform } from './platform-data';
import { PlatformCanvas } from './platform-canvas';
import { LegacyWork } from './legacy-work';
import { WorkCanvas } from './work-canvas';
import w from './writing.module.css';
import s from './platform.module.css';

const fresh = { staleTime: 0, gcTime: 0, retry: false } as const;

function useCanvasIO(businessId: string): CanvasIO {
  const tasks = useContext(DayContext);
  const {growth:utils,client} = trpc.useUtils();
  const library = client?.library;
  const change = trpc.growth.changeCanvas.useMutation({ retry: false });
  const save = trpc.growth.changeWorkBasis.useMutation({ retry: false });
  const refreshResults = () => {
    void utils.summary.invalidate({ businessId });
    void utils.scheduleRead.invalidate({ businessId });
  };
  const resolve = trpc.growth.resolveAttempt.useMutation({ retry: false, onSuccess: refreshResults });
  const cancel = trpc.growth.requestCancellation.useMutation({ retry: false, onSuccess: refreshResults });
  const create = trpc.growth.createCanvas.useMutation({ retry: false });
  return {
    media: library && {
      // Inline preview only accepts images. Play video from the owner's short-lived read URL.
      preview: (documentId, video) => video
        ? library.download.mutate({ documentId }) : library.preview.mutate({ documentId }),
      page: key => library.grantPage.query(key),
      save: async (input,retry) => {
        const {requestId} = input.command;
        if (retry) {
          const prior = await library.grantReceipt.query({requestId});
          if (prior && 'versionId' in prior) return prior;
        }
        try {
          return await library.mediaEdit.mutate(input);
        } catch (error) {
          if (error instanceof Error && /^GROWTH_(?!UNAVAILABLE)/.test(error.message)) throw error;
          const result = await library.grantReceipt.query({requestId});
          if (result && 'versionId' in result) return result;
          throw error;
        }
      },
    },
    load: key => utils.canvas.fetch(key, fresh),
    history: input => utils.platformHistory.fetch(input, fresh),
    compare: input => utils.basisDetail.fetch(input, fresh),
    attempts: input => utils.targetAttempts.fetch(input, fresh),
    // A post-refresh lookup must not join a request started before permissions changed.
    receipt: input => client.growth.targetReceipt.query(input),
    preview: input => utils.canvasPreview.fetch(input, fresh),
    save: input => save.mutateAsync(input),
    create: input => create.mutateAsync(input),
    change: async input => {
      const result = await change.mutateAsync(input);
      // The new work must also be listed if the user skips the shortcut and goes straight to the directory.
      if (input.op === 'derive') await utils.summary.invalidate({ businessId });
      if (input.op === 'target' || input.op === 'confirm') refreshResults();
      else if (input.op === 'save' && input.action !== 'edit') void tasks?.update();
      return result;
    },
    resolve: input => resolve.mutateAsync(input),
    cancel: input => cancel.mutateAsync(input),
  };
}

export function StartPlatforms({ io, slot, businessId, primary, opened, back, missing, setGoal }: {
  missing: Platform[]; setGoal: (p: Platform) => void;
  io: CanvasIO; slot: Slot; businessId: string; primary?: Platform | null; opened: (workItemId: string) => void; back: () => void;
}) {
  // The API validates UTF-16 length. Never leave half a surrogate pair at the cut.
  const [title, setTitle] = useState(() => (slot.title || slot.direction || '').trim().slice(0, 160).replace(/[\uD800-\uDBFF]$/, ''));
  const [main, setMain] = useState<Platform | ''>(slot.platforms.length === 1 ? slot.platforms[0]
    : primary && slot.platforms.includes(primary) ? primary : '');
  const [selection, select] = useState<WorkStart['forms']>(() =>
    Object.fromEntries(slot.platforms.map(p => [p, forms[p][0]])));
  const [preview, show] = useState<StartPreview>();
  const [issue, error] = useState('');
  const shortTitle = useRef<HTMLInputElement>(null);
  const basis = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef<Parameters<CanvasIO['create']>[0] | null>(null);
  const sending = useRef(false);
  async function proceed() {
    if (sending.current || !main || (missing.length && !pending.current)) return;
    sending.current = true;
    setBusy(true);
    error('');
    const work = { businessId, title: title.trim(), primary: main, forms: selection, slotId: slot.id };
    try {
      if (preview) {
        pending.current ??= { work, previewHash: preview.previewHash, requestId: crypto.randomUUID() };
        const origin = location.href;
        const result = await io.create(pending.current);
        if (location.href === origin) await opened(result.workItemId);
      } else {
        show(await io.preview(work));
        requestAnimationFrame(() => basis.current?.focus());
      }
    } catch (e) {
      if (pending.current && !(e instanceof Error && /^GROWTH_(?!UNAVAILABLE)/.test(e.message))) {
        error('尚未确认结果，请核对原请求。');
      } else {
        pending.current = null;
        show(undefined);
        error(e instanceof Error && e.message === 'GROWTH_VERSION_CONFLICT'
          ? '计划已更新或已在另一处开作。请返回目录，查看最新安排。'
          : '无法按当前选择开作，请核对平台主次、定位、目标和计划。');
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return <section className={[w.frame, s.shell, s.start].join(' ')}>
    <header className={w.header}>
      <h2>核对平台与形式</h2>
      <button disabled={busy || !!pending.current} onClick={back}>返回选题目录</button>
    </header>
    <div className={w.details + ' ' + w.dock}>
      <p>原题　{preview?.originalTitle || slot.title || '待填写'}</p>
      <fieldset disabled={busy || !!preview} className={s.list}>
        <label>作品短标题<input ref={shortTitle} value={title} onChange={e => setTitle(e.target.value)}/></label>
        <small>{title.trim().length} / 160 字，完整原题保留。选定后主账号不随筛选改变。</small>
        {title.trim().length > 160 && <p role="alert">请缩短作品标题，原题不会改变。</p>}
        <label>主账号<select disabled={!!primary || slot.platforms.length === 1} value={main} onChange={e => setMain(e.target.value as Platform)}>
          <option value="">选择主账号</option>
          {slot.platforms.map(p => <option key={p} value={p}>{PLATFORMS[p].name}</option>)}
        </select></label>
        {slot.platforms.map(p => <label key={p}>{PLATFORMS[p].name}
          <select value={selection[p]} onChange={e => select({ ...selection, [p]: e.target.value as Form })}>
            {forms[p].map(f => <option key={f} value={f}>{formats[f]}</option>)}
          </select></label>)}
      </fieldset>
      {preview && <div ref={basis} tabIndex={-1} className={w.note}>
        <p>计划日期　{preview.plannedOn}</p>
        {preview.direction && <p>内容方向　{preview.direction}</p>}
        {preview.targets.map(t => <p key={t.platform}>{PLATFORMS[t.platform].name} · {formats[t.form]} · {modes[t.mode]}</p>)}
      </div>}
      {!!missing.length && !pending.current && <p role="alert">
        {missing.map(p => PLATFORMS[p].name).join('、')} 未设目标，请先确认本阶段目标。
        <button onClick={() => setGoal(missing[0])}>去设目标</button>
      </p>}
      {issue && <p role="alert">{issue}</p>}
      <div className={s.buttons}>
        {preview && !pending.current && <button disabled={busy} onClick={() => {
          show(undefined);
          requestAnimationFrame(() => shortTitle.current?.focus());
        }}>返回修改</button>}
        <button className={w.next} onClick={proceed}
          disabled={busy || (!!missing.length && !pending.current) || !main || !title.trim() || title.trim().length > 160}>
          {pending.current ? '核对原请求' : preview ? '确认开作' : '核对开作依据'}</button>
      </div>
    </div>
  </section>;
}

type Props = LoopPageProps & { slot: Slot };
export function PlatformWorkspace(props: Props) {
  const { slot, open, facts, readOnly } = props;
  const io = useCanvasIO(facts.businessId);
  const utils = trpc.useUtils();
  const [mapped, setMapped] = useState(false);
  const { from } = useWorkspaceHistory();
  const businessId = facts.businessId;
  const choose = (id: string) => {
    if (id !== slot.workItemId) return open('works', 'work-' + id, 'all');
    setMapped(true);
    void utils.growth.summary.invalidate({ businessId });
  };
  if (slot.workItemId && (mapped || (slot.id.startsWith('work-') && !props.daySlot))) {
    const fromWork = from && typeof from === 'object' && 'fromWork' in from && from.fromWork;
    return <LoadCanvas focus={taskFocus(props)} day={facts.today} io={io}
      workItemId={slot.workItemId} businessId={businessId} readOnly={!!readOnly}
      open={choose} back={() => fromWork ? workspaceHistory.back() : open('works')}/>;
  }
  if (slot.workItemId) return <Existing {...props} workItemId={slot.workItemId} io={io} opened={choose}/>;
  return <StartPlatforms io={io} businessId={businessId} slot={slot} primary={slot.platforms.find(p => p === facts.primaryPlatform)}
    missing={slot.platforms.filter(p => !facts.goals.some(g => g.platform === p && g.weeks.some(n => n > 0)))}
    setGoal={p => open('goals', null, p)}
    opened={async () => {
      // The refreshed slot is now taken, so this picker unmounts. Navigate via the shell, not its local state.
      const origin = location.href;
      await utils.growth.summary.invalidate({ businessId });
      if (location.href === origin) open('works', slot.id);
    }} back={() => { void utils.growth.summary.invalidate(); open('topics'); }}/>;
}

function Existing(props: Props & { workItemId: string; io: CanvasIO; opened: (id: string) => void }) {
  const { facts, io, workItemId, opened, readOnly, open } = props;
  const key = { businessId: facts.businessId, workItemId };
  const check = trpc.growth.previewLegacyWork.useQuery(key, { ...fresh, refetchOnWindowFocus: false, refetchOnMount: 'always' });
  const confirm = trpc.growth.confirmLegacyWork.useMutation({ retry: false });
  const utils = trpc.useUtils();
  if (check.isError) return <button onClick={() => check.refetch()}>重新读取作品状态</button>;
  if (!check.data || !check.isFetchedAfterMount) return <p role="status">正在核对作品…</p>;
  if ('mapped' in check.data) return <LoadCanvas focus={taskFocus(props)} {...key} day={props.slot.plannedOn} io={io}
    readOnly={!!readOnly} open={opened} back={() => open('works')}/>;
  return <>
    {!check.data.reason && !readOnly && <LegacyWork preview={check.data} readOnly={false} openWork={opened}
      confirm={input => confirm.mutateAsync(input)} reload={() => utils.growth.previewLegacyWork.fetch(key, fresh)}/>}
    <WorkCanvas {...props}/>
  </>;
}

function taskFocus({ dayView, view, publicationId }: Props) {
  return dayView && { panel: dayView, platform: view.platform, publicationId };
}

type LoadProps = {
  focus?: ReturnType<typeof taskFocus>; day: string; io: CanvasIO; businessId: string; workItemId: string; readOnly: boolean; back: () => void;
  open: (id: string) => void;
};

function LoadCanvas(props: LoadProps) {
  const profile = useContext(AccountReads)?.profile;
  const delayed = useDelayedRefresh(profile ?? { data: null, isFetchedAfterMount: false, isError: false, error: null });
  const actor = profile?.isFetchedAfterMount && (!profile.isError || delayed) ? profile.data?.id : undefined;
  if (profile && !profile.isFetchedAfterMount && !profile.isError) return <p role="status">正在核对账号…</p>;
  if (profile && !actor) return <button onClick={() => profile.refetch()}>未能核对账号，点击重试</button>;
  return <VerifiedCanvas key={JSON.stringify([actor,props.businessId,props.workItemId])} actor={actor} {...props}/>;
}

function VerifiedCanvas({ io, businessId, workItemId, ...props }: LoadProps & {actor?: string}) {
  const query = trpc.growth.canvas.useQuery({ businessId, workItemId }, { ...fresh, refetchOnWindowFocus: false, refetchOnMount: 'always' });
  const delayed = useDelayedRefresh(query);
  if (query.isError && !delayed) return <button onClick={() => query.refetch()}>重新读取画布</button>;
  if (!query.data || !query.isFetchedAfterMount) return <p role="status">正在读取画布…</p>;
  return <PlatformCanvas {...props} io={io} initial={query.data}/>;
}
