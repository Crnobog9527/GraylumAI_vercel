/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useLayoutEffect, useRef, useState } from 'react';
import { Columns2, X } from 'lucide-react';
import type { CanvasData } from '@repo/api/src/shared/growth';
import type { inferRouterInputs, inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@repo/api/src/root';
import { trpc } from '@/trpc/client';
import { useDelayedRefresh } from '../account-reads';
import type { Body, Copy } from './model';
import { changedSentences } from './version-history';
import s from './writing.module.css';
import c from './manuscript.module.css';

type Api = inferRouterOutputs<AppRouter>['opc'];
type Options = Extract<Api['manuscriptOptions'], { enabled: true }>;
type Quote = Extract<Api['manuscriptCompare'], { state: 'quoted' }>;
type Result = Extract<Api['manuscriptCompare'], { state: 'compared' }>['results'][number];
type Props = {
  businessId: string; workItemId: string; manuscript: Body; copy: Copy; disabled: boolean; modified: boolean;
  saving: (busy: boolean) => void; reconcile: (message: string) => Promise<void>;
} & ({ canvas?: undefined; saved: (body: Body) => void } | {
  canvas: NonNullable<inferRouterInputs<AppRouter>['opc']['manuscriptCompare']['canvas']>; scopeName: string;
});

export function CanvasCompare({ data, index, name, ...props }: {
  data: CanvasData; index: number; name: string;
} & Pick<Props, 'saving' | 'reconcile' | 'disabled' | 'modified'>) {
  const { businessId, workItemId, shared, view } = data;
  const target = view.targets[index];
  const detail = data.details[index];
  const content = target ? detail.content : shared;
  const id = target ? detail.selectedId : shared?.bodyId;
  const version = target ? target.version : shared?.bodyVersion;
  if (target ? target.reason || target.basisReview || target.state === 'position' || target.state === 'locked'
    || target.state === 'unavailable' || detail.content?.outdated.length : !shared || shared.needsRoot) return null;
  if (!content?.body || !id || !version) return <small>保存正文或脚本后可进行多版对比。</small>;
  const title = content.title ?? data.title;
  const canvas = target
    ? { manifestRevision: view.manifestRevision, targetId: target.targetId, targetRevision: detail.targetRevision }
    : { manifestRevision: view.manifestRevision, previewHash: shared!.previewHash };
  return <ManuscriptCompare key={JSON.stringify([businessId, workItemId, canvas, id, props.modified])} {...props}
    canvas={canvas} scopeName={name} businessId={businessId} workItemId={workItemId}
    manuscript={{ title, id, version, status: detail?.final ? 'final' : 'draft', body: content.body }}
    copy={{ title, description: content.description ?? '', version: target ? version : shared?.copyVersion ?? version }} />;
}
const fresh = { retry: false, gcTime: 0, refetchOnMount: 'always', refetchOnWindowFocus: 'always' } as const;

export function ManuscriptCompare(props: Props) {
  const access = trpc.firstLoop.access.useQuery(undefined, fresh);
  const plan = trpc.user.getEntitlements.useQuery(undefined, fresh);
  const planDelayed = useDelayedRefresh(plan);
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, show] = useState(false);
  if (!access.isFetchedAfterMount || !plan.isFetchedAfterMount || access.isError || (plan.isError && !planDelayed)
    || !access.data?.localSimulation || !plan.data?.allowFusionCompare || plan.data.level !== 'gold') return null;
  return <>
    <button disabled={props.disabled || props.modified} onClick={() => { show(true); dialog.current?.showModal(); }}>
      <Columns2 size={15} />多版对比
    </button>
    {props.modified && <small>先保存修改，再对比。</small>}
    <dialog ref={dialog} aria-label="多版对比" className={c.dialog} onClose={() => show(false)}
      onCancel={e => { if (props.disabled) e.preventDefault(); }}>
      {open && <Load {...props} close={() => dialog.current?.close()} />}
    </dialog>
  </>;
}

type Open = Props & { close: () => void };
function Load(props: Open) {
  const options = trpc.opc.manuscriptOptions.useQuery(undefined, fresh);
  const data = options.data;
  return <>
    <header><h3>多版对比 <small>模拟练习</small></h3>
      <button aria-label="退出对比" disabled={props.disabled} onClick={props.close}><X size={16} /></button>
    </header>
    {options.isError ? <p role="alert">无法核对可用模型和权限。<button onClick={() => void options.refetch()}>重试</button></p>
      : !options.isFetchedAfterMount ? <p role="status">正在读取可用模型…</p>
        : !data?.enabled || !data.usable ? <p>当前没有足够的可用模型，暂时无法对比。</p>
          : <Picker key={JSON.stringify(data)} {...props} options={data} />}
  </>;
}

function Picker(props: Open & { options: Options }) {
  const { options, manuscript, copy, businessId, workItemId, close, saving, reconcile, canvas } = props;
  const [skill, setSkill] = useState<'opening' | 'ending'>('opening');
  const [quick, setQuick] = useState<'question' | 'action'>('question');
  const [include, setInclude] = useState(false);
  const [models, choose] = useState(options.defaultModelIds);
  const [quote, setQuote] = useState<Quote>();
  const [rows, setRows] = useState<Result[]>();
  const columns = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (skill !== 'ending') return;
    columns.current?.querySelectorAll('article > p').forEach(text => {
      text.scrollTop = text.scrollHeight;
      const mark = text.querySelector('mark');
      if (mark) {
        const offset = mark.getBoundingClientRect().top - text.getBoundingClientRect().top;
        if (offset < 0) text.scrollTop += offset - 4;
      }
    });
  }, [rows, skill]);
  const [picked, pick] = useState<Result>();
  const [issue, warn] = useState('');
  const [pending, wait] = useState('');
  const busy = useRef(false);
  const request = useRef<string | null>(null);
  const task = trpc.opc.manuscriptCompare.useMutation({ retry: false });
  const max = Math.min(options.maxModels, options.models.length);
  const input = { businessId, workItemId, sourceContentId: manuscript.id, expectedVersion: manuscript.version,
    copyVersion: copy.version, canvas, skill, quick, includeDescription: include, modelIds: models };
  function reset() {
    setRows(undefined);
    pick(undefined);
    setQuote(undefined);
    warn('');
  }
  async function run(action: 'quote' | 'compare' | 'adopt') {
    if (props.disabled || props.modified || busy.current || (action !== 'quote' && !quote) || (action === 'adopt' && !picked?.text)) return;
    busy.current = true;
    warn('');
    wait(action === 'quote' ? '正在核价…' : action === 'compare' ? '正在模拟改写…' : '正在保存…');
    if (action === 'adopt') saving(true);
    try {
      const step = action === 'quote' ? { action } as const : action === 'compare' ? { action, quote: quote!.quote } as const
        : { action, quote: quote!.quote, modelId: picked!.modelId, proposal: picked!.proposal,
          requestId: request.current ??= crypto.randomUUID() } as const;
      const result = await task.mutateAsync({ ...input, step });
      if (result.state === 'quoted') {
        if (result.credits <= 0 || !Number.isSafeInteger(result.credits) || result.columns.length !== models.length
          || result.columns.some((column, i) => column.modelId !== models[i]) || !result.quote) throw Error();
        setQuote(result);
      } else if (result.state === 'compared') setRows(result.results);
      else {
        close();
        if (result.state === 'applied' && canvas) await reconcile('已采纳所选版本，其他稿件不变。');
        else if (result.state === 'saved' && !props.canvas) props.saved(result.row);
        else throw Error();
      }
    } catch (error) {
      const denied = error instanceof Error && error.message === 'OPC_COMPARE_DENIED';
      const stale = error instanceof Error && ['OPC_COMPARE_STALE', 'OPC_VERSION_CONFLICT'].includes(error.message);
      reset();
      const message = denied ? '当前无法使用这份稿件进行对比，请核对权限和作品状态。'
        : stale ? '稿件或报价已变化，请核对后重新对比。' : action === 'adopt'
        ? '未收到保存确认，请核对当前稿件和历史版本。' : '无法确认报价或使用权限，请稍后重试。';
      if (stale || action === 'adopt') {
        close();
        await reconcile(message);
      } else warn(message);
    } finally {
      if (action === 'adopt') saving(false);
      busy.current = false;
      wait('');
    }
  }

  return <>
    <p>只改第 {manuscript.version} 版{props.canvas ? props.scopeName + '正文' : '共用正文'}的{skill === 'opening' ? '开头' : '结尾'}，原稿会保留。
      {props.canvas ? '标题、简介和其他稿件不变。' : '标题、简介和平台稿不变。'}</p>
    {!quote ? <>
      <fieldset disabled={!!pending}>
        <legend>改写技巧 · 模拟 Skill</legend>
        <button aria-pressed={skill === 'opening'} onClick={() => setSkill('opening')}>强化开头</button>
        <button aria-pressed={skill === 'ending'} onClick={() => setSkill('ending')}>补充结尾</button>
      </fieldset>
      <fieldset disabled={!!pending}>
        <legend>快捷要求</legend>
        <button aria-pressed={quick === 'question'} onClick={() => setQuick('question')}>用提问引导</button>
        <button aria-pressed={quick === 'action'} onClick={() => setQuick('action')}>给一个行动建议</button>
      </fieldset>
      <fieldset disabled={!!pending}>
        <legend>引用 · 已保存的正文和标题「{copy.title}」</legend>
        {copy.description && <button aria-pressed={include} onClick={() => setInclude(!include)}>带入简介</button>}
        {include && <p>{copy.description}</p>}
      </fieldset>
      <fieldset disabled={!!pending}>
        <legend>对比数量</legend>
        {Array.from({ length: max - options.minModels + 1 }, (_, i) => options.minModels + i).map(n =>
          <button key={n} aria-pressed={n === models.length}
            onClick={() => choose([...new Set([...models, ...options.models.map(m => m.id)])].slice(0, n))}>{n} 版</button>)}
      </fieldset>
      <fieldset disabled={!!pending}>
        <legend>模型 · 已选 {models.length} 款（最少 {options.minModels} 款，最多 {max} 款）</legend>
        {options.models.map(m => <button key={m.id} aria-pressed={models.includes(m.id)}
          disabled={!models.includes(m.id) && models.length >= max}
          onClick={() => choose(models.includes(m.id) ? models.filter(id => id !== m.id) : [...models, m.id])}>{m.name}</button>)}
      </fieldset>
    </> : <>
      {rows ? <p>标黄的是新增内容。本次为模拟练习，不扣积分。</p> : <>
      <p>{quick === 'question' ? '用提问引导' : '给一个行动建议'} · 引用正文、标题{include && '和简介'}</p>
      <div className={c.cost}>{quote.columns.map(column =>
        <p key={column.modelId}>{column.name}<b>最多 {column.credits} 积分</b></p>)}</div>
      <p>按当前配置最多 {quote.credits} 积分。本次仅用模板模拟，不调用模型，不扣积分。</p>
      </>}
      {rows && !rows.some(row => row.text) && <p role="status">没有可采纳的稿件，请重新选择。</p>}
      {rows && <div ref={columns} className={c.columns}>
        <article><b>原稿 · 第 {manuscript.version} 版</b><p>{manuscript.body}</p></article>
        {rows.map(row => <article key={row.modelId} data-picked={picked === row}>
          <b>{row.name}</b>
          {row.text ? <p>{changedSentences(row.text, manuscript.body)}</p> : <p role="alert">未生成可用稿件</p>}
          <div className={s.actions}>
            {row.text && <button disabled={!!pending} aria-pressed={picked === row} onClick={() => pick(row)}>
              {picked === row ? '已选中' : '选这版'}</button>}
            {picked !== row && <button disabled={!!pending} onClick={() => setRows(rows.filter(r => r !== row))}>移除</button>}
          </div>
        </article>)}
      </div>}
    </>}
    {issue && <p role="alert">{issue}</p>}
    <footer>
      {pending ? <span role="status">{pending}</span> : <>
        {quote && <button onClick={reset}>重新选择</button>}
        <button onClick={close}>{rows ? '拒绝全部' : '取消'}</button>
        {rows ? <button className={s.next} disabled={!picked} onClick={() => run('adopt')}>采纳并另存新版</button>
          : quote ? <button className={s.next} onClick={() => run('compare')}>开始模拟对比</button>
            : <button className={s.next} disabled={models.length < options.minModels || models.length > max}
              onClick={() => run('quote')}>查看报价</button>}
      </>}
    </footer>
  </>;
}
