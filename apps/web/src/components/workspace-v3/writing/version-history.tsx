/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useRef, useState } from 'react';
import { trpc } from '@/trpc/client';
import type { Body, Copy, Work } from './model';
import c from './canvas.module.css';

type Source = { businessId: string; workItemId: string; latest: Copy }
  | { versions: Work['content']; latest: Body; script: boolean };

export function VersionHistory({ source }: { source: Source }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, select] = useState<number | null>(null);
  const label = 'versions' in source ? (source.script ? '口播稿' : '正文') : '包装';
  const latest = source.latest.version;
  return <>
    <button onClick={() => { select(latest); dialog.current?.showModal(); }}>
      {label === '包装' ? '历史版本' : label + '历史版本'}
    </button>
    <dialog className={c.history} ref={dialog} aria-label={label + '历史版本'} onClose={() => select(null)}>
      <header>
        <strong>{label}历史版本</strong>
        <button onClick={() => dialog.current?.close()}>退出对比</button>
      </header>
      <p>只读 · 仅显示已保存的内容，未保存的修改会保留。</p>
      {selected !== null && <>
        <div className={c.pager}>
          <button disabled={selected <= 1} onClick={() => select(selected - 1)}>上一版</button>
          <span>第 {selected} 版 / 共 {latest} 版</span>
          <button disabled={selected >= latest} onClick={() => select(selected + 1)}>下一版</button>
        </div>
        {selected === 1 && <p>这是首版，没有更早的版本。</p>}
        {'versions' in source
          ? <BodyPair {...source} selected={selected} />
          : <CopyPair {...source} selected={selected} />}
      </>}
    </dialog>
  </>;
}

function BodyPair({ versions, latest, selected, script }: Extract<Source, { versions: unknown }> & { selected: number }) {
  const read = (version: number) => {
    const row = versions.find(item => item.version === version);
    if (row && !row.contentAvailable) return null;
    const value = version === latest.version ? latest : row;
    return value && { title: value.title ?? '', text: value.body };
  };
  return <Pair selected={selected} label={script ? '口播稿' : '正文'} before={read(selected - 1)} after={read(selected)} />;
}

const fresh = { staleTime: 0, refetchOnMount: 'always', retry: false, gcTime: 0 } as const;

function CopyPair({ businessId, workItemId, selected, latest }: Extract<Source, { businessId: string }> & { selected: number }) {
  const input = { businessId, workItemId };
  const older = trpc.growth.workCopy.useQuery({ ...input, version: Math.max(1, selected - 1) }, { ...fresh, enabled: selected > 1 });
  const newer = trpc.growth.workCopy.useQuery({ ...input, version: selected }, { ...fresh, enabled: selected !== latest.version });
  const needed = [...(selected > 1 ? [older] : []), ...(selected !== latest.version ? [newer] : [])];
  if (needed.some(query => query.isError)) return <p role="alert">版本读取失败。
    <button onClick={() => needed.forEach(query => void query.refetch())}>重试</button></p>;
  if (needed.some(query => !query.isFetchedAfterMount || query.isFetching)) return <p role="status">正在读取…</p>;
  const read = (copy: Copy | null | undefined, version: number) =>
    copy?.version === version ? { title: copy.title, text: copy.description } : null;
  return <Pair selected={selected} label="简介" before={read(older.data?.copy, selected - 1)}
    after={read(selected === latest.version ? latest : newer.data?.copy, selected)} />;
}

// Match each occurrence once, including repeated lines, without a quadratic comparison.
export function changedSentences(text: string, other: string) {
  const split = (value: string) => value.split(/(?<=[。！？!?；;\n])|(?<=\.)(?=\s)/u);
  const remaining = new Map<string, number>();
  for (const sentence of split(other)) {
    const key = sentence.trim();
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  return split(text).map((sentence, index) => {
    const key = sentence.trim();
    const count = remaining.get(key) ?? 0;
    if (!key) return sentence;
    if (!count) return <mark key={index}>{sentence}</mark>;
    remaining.set(key, count - 1);
    return sentence;
  });
}

type Entry = { title: string; text: string };
function Pair({ selected, label, before, after }: {
  selected: number; label: string; before?: Entry | null; after?: Entry | null;
}) {
  const titleChanged = before && after && before.title !== after.title;
  const changed = before && after && before.text !== after.text;
  function column(version: number, entry?: Entry | null) {
    const other = version === selected ? before : after;
    return <article key={version}>
      <h4>第 {version} 版</h4>
      {entry ? <>
        <small>标题{titleChanged && ' · 有变化'}</small>
        <p>{titleChanged && other && entry.title ? changedSentences(entry.title, other.title) : entry.title || '未填标题'}</p>
        <small>{label}{changed && ' · 有变化'}</small>
        <p>{changed && other && entry.text ? changedSentences(entry.text, other.text) : entry.text || '未填' + label}</p>
      </> : <p role="alert">这一版暂不可用</p>}
    </article>;
  }
  return <>
    {before && after && !titleChanged && !changed && <p>两版内容相同。</p>}
    <div key={selected} className={c.pair}>
      {selected > 1 && column(selected - 1, before)}
      {column(selected, after)}
    </div>
  </>;
}
