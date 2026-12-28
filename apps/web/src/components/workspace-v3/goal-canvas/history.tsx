/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useEffect, useState } from 'react';
import { addDays, type StageHeader, type HistoryDetail, type TransitionDetail, type ReceiptPage } from '@repo/api/src/shared/growth';
import { trpc } from '@/trpc/client';
import { PLATFORMS } from '../platforms';
import { fresh } from './positioning';
import { formatGoal, sum } from './adjustment';
import { migrate, outcome, recover } from './pending';
import { StageTransition } from './transition';
import { HistoryStats, stamp } from './history-stats';
import s from './goals.module.css';
import h from './history.module.css';

type Props = { actor: string; businessId: string; transitions?: boolean; readOnly?: boolean };
function Retry({ retry }: { retry: () => void }) {
  return <p role="alert">暂时无法读取记录。<button className={s.link} onClick={retry}>重新读取</button></p>;
}

export function History({ actor, businessId, transitions, readOnly, back }: Props & { back: () => void }) {
  const Detail = transitions ? NextDetail : PlainDetail;
  const [selected, select] = useState<string>();
  const [notice, announce] = useState('');
  function open(id: string, result = '') {
    select(id);
    announce(result);
  }
  const list = trpc.growth.stageList.useInfiniteQuery({ businessId }, {
    ...fresh, getNextPageParam: page => page.nextCursor ?? undefined,
  });
  const rows = list.data?.pages.flatMap(page => page.rows) ?? [];
  const id = selected ?? rows[0]?.id;
  return <section className={s.coach} aria-label="阶段回看">
    <header className="flex items-center justify-between">
      <h2>阶段回看 <small>{transitions && !readOnly ? '全部平台' : '只读 · 全部平台'}</small></h2>
      <button className={s.link} onClick={back}>返回目标页</button>
    </header>
    {notice && <p role="status">{notice}</p>}
    {list.isError ? <Retry retry={() => void list.refetch()} /> :
      !list.isFetchedAfterMount ? <p role="status">正在读取阶段…</p> :
      !id ? <p>还没有已确认的阶段。</p> :
      <div className={h.layout}>
        <nav aria-label="选择阶段">
          {rows.map(row => <button key={row.id} aria-pressed={id === row.id} onClick={() => open(row.id)}>
            <b>第 {row.number} 阶段</b> · {row.ended ? '已结束' : row.today < row.startsOn ? '未开始' : '进行中'}
            <small>{row.startsOn} 至 {addDays(row.endExclusive, -1)}</small>
          </button>)}
          {list.hasNextPage && <button className={s.link} disabled={list.isFetching}
            onClick={() => void list.fetchNextPage()}>查看更早阶段</button>}
        </nav>
        <Detail key={actor + businessId + id} actor={actor} businessId={businessId} stageId={id} rows={rows}
          readOnly={readOnly} open={open} />
      </div>}
  </section>;
}

type DetailProps = Props & { stageId: string; rows: StageHeader[]; open: (id: string) => void };
function PlainDetail(props: DetailProps) {
  const { businessId, stageId } = props;
  const detail = trpc.growth.stageDetail.useQuery({ businessId, stageId }, fresh);
  return <RecordView {...props} detail={detail} />;
}

function NextDetail(props: DetailProps) {
  const { businessId, stageId } = props;
  const detail = trpc.growth.transitionDetail.useQuery({ businessId, stageId }, fresh);
  return <RecordView {...props} detail={detail} />;
}

function RecordView({ actor, businessId, stageId, rows, readOnly, open, detail }: DetailProps & {
  detail: { data?: HistoryDetail | TransitionDetail; isError: boolean; isFetchedAfterMount: boolean; isFetching: boolean; refetch: () => unknown };
}) {
  const input = { businessId, stageId };
  const receipts = trpc.growth.stageReceipts.useQuery(input, fresh);
  const data = detail.data;
  if (detail.isError) return <Retry retry={() => void detail.refetch()} />;
  if (!detail.isFetchedAfterMount || !data) return <p role="status">正在读取四周记录…</p>;
  return <div className={h.content}>
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div><h3>第 {data.stage.number} 阶段 · 四周实绩</h3>
        <small>最新统计 {stamp(data.asOf, data.stage.timeZone)}（{data.stage.timeZone === 'Asia/Shanghai' ? '上海时间' : data.stage.timeZone}）
          · 目标修订 {data.stage.revision}</small>
      </div>
      <button className={s.link} disabled={detail.isFetching || receipts.isFetching}
        onClick={() => { void detail.refetch(); void receipts.refetch(); }}>刷新记录</button>
    </div>
    <HistoryStats data={data} stages={rows} />
    {'transition' in data && <StageTransition actor={actor} data={data} open={open} readOnly={readOnly}
      refreshing={detail.isFetching} reload={() => void detail.refetch()} />}
    {receipts.isError ? <Retry retry={() => void receipts.refetch()} /> :
      receipts.isFetchedAfterMount && receipts.data && <Saved actor={actor} page={receipts.data} />}
  </div>;
}


function Saved({ actor, page }: { actor: string; page: ReceiptPage }) {
  const { stage, businessId, goals, receipts } = page;
  useEffect(() => migrate({ actor, businessId, stage }), [actor, businessId, stage]);
  const pending = recover({ actor, businessId, stage });
  return <section className="grid gap-2">
    {pending.map(request => <p role="status" key={request.requestId}>
      {PLATFORMS[request.goals[0].platform].name} 调至 {formatGoal(sum(request.goals[0].weeks))} · {outcome(page, request) ?? '原结果待查'}
    </p>)}
    <details><summary>目标调整记录 · {goals.length} 个版本</summary>
      {goals.map(g => <p key={g.id}>
        {PLATFORMS[g.platform].name} 第 {g.version} 版{g.current && '（当前）'} · {formatGoal(sum(g.weeks))} 次
        <small>每周 {g.weeks.map(formatGoal).join(' / ')} · {stamp(g.confirmedAt, stage.timeZone)}
          {receipts.some(r => r.goals.some(saved => saved.id === g.id && saved.version === g.version)) ? ' · 已保存' : ''}
        </small>
      </p>)}
    </details>
  </section>;
}
