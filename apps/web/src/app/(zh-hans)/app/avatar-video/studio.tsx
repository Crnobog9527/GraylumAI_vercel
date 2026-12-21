'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useRef, useState } from 'react';
import Link from 'next/link';
import { Film, ArrowUpRight } from 'lucide-react';
import { trpc } from '@/trpc/client';
import { Button } from '@/components/ui/button';
import { ReportPaywallDialog } from '@/components/paywall/ReportPaywallDialog';
import { Creation } from './creation';
import s from './studio.module.css';

// Only the staging studio document and isolated browser tests opt in.
export function Studio({ allowRehearsal = false }: { allowRehearsal?: boolean }) {
  const query = trpc.avatarVideo.topics.useQuery(undefined, { retry: false, refetchOnMount: 'always', gcTime: 0 });
  const [paywall, setPaywall] = useState(true);
  const [version, setVersion] = useState('');
  const [quality, setQuality] = useState<'standard' | 'turbo'>('turbo');
  const [ratio, setRatio] = useState<'9:16' | '16:9' | '1:1'>('9:16');
  const [kind, setKind] = useState<'photo' | 'digital_twin'>('digital_twin');
  const [look, setLook] = useState('');
  const scriptArea = useRef<HTMLHeadingElement>(null);
  const run = trpc.avatarVideo.simulate.useMutation({ retry: false });
  const topics = query.data?.topics ?? [];
  const selected = topics.find(topic => topic.versionId === version);
  const seconds = selected ? Math.max(1, Math.ceil(Array.from(selected.script).length / 4)) : 0;
  const rate = quality === 'standard' ? 30 : 15;
  const changed = run.error?.data?.code === 'CONFLICT' || (version && !selected);
  function refresh() {
    setVersion('');
    run.reset();
    void query.refetch();
  }
  return <main className={s.page}>
    <header className={s.header}>
      <h1><Film aria-hidden size={24} />数字分身创作</h1>
      <Link href="/app/library">资料库 <ArrowUpRight aria-hidden size={16} /></Link>
    </header>
    <p className={s.note}>模拟体验 · 使用示例分身，不上传人像和声音，不扣积分，不生成真实视频。</p>
    {allowRehearsal && query.data?.member && !query.isError && <>
      <Creation onSelect={(photo, name) => {
        setKind(photo ? 'photo' : 'digital_twin');
        setLook(name);
        run.reset();
        scriptArea.current?.focus();
      }} />
      <h2 ref={scriptArea} tabIndex={-1}>口播视频{look && <small> · 示例外观：{look}</small>}</h2>
    </>}
    {query.isError ? <div role="alert">选题暂时无法读取。<Button variant="outline" onClick={refresh}>重试</Button></div>
      : !query.data ? <p role="status">正在读取定稿…</p>
      : !query.data.member ? <>
        <p>数字分身仅限 Pro 和 Gold 会员使用。</p>
        <Button onClick={() => setPaywall(true)}>查看会员方案</Button>
        {paywall && <ReportPaywallDialog scene="coach" onClose={() => setPaywall(false)} />}
      </> : !topics.length ? <section>
        <h2>还没有已定稿的口播稿</h2>
        <p>在视频选题里定稿口播稿，再回到这里选择。</p>
        <Button variant="outline" onClick={refresh}>重新读取</Button>
      </section> : <div className={s.columns}>
        <section>
          <h2>选题 <small>{topics.length}</small></h2>
          <div className={s.list}>
            {topics.map(t => <button type="button" key={t.versionId} aria-pressed={version === t.versionId}
              disabled={run.isPending} onClick={() => { setVersion(t.versionId); run.reset(); }}>
              <small>{t.business} · {t.platform} · {t.account}</small>
              <strong>{t.topic}</strong>
              <small>口播稿已定稿 · 第 {t.version} 版</small>
            </button>)}
          </div>
        </section>
        <section aria-live="polite">
          {changed ? <div role="alert">定稿已变更或不可用，请重新选择。<Button variant="outline" onClick={refresh}>刷新选题</Button></div>
          : !selected ? <p>选择一条选题，自动带入已定稿的口播稿。</p>
          : <>
            <h2>{selected.title}</h2>
            <Link href={'/app/library?item=' + selected.workItemId}>查看原稿 · 第 {selected.version} 版 <ArrowUpRight size={15} /></Link>
            <div className={s.script}>{selected.script}</div>
            <fieldset disabled={run.isPending} onChange={() => run.reset()}>
              <label>示例分身<select value={kind} onChange={e => { setLook(''); setKind(e.target.value === 'photo' ? 'photo' : 'digital_twin'); }}>
                <option value="digital_twin">视频训练版</option><option value="photo">照片版</option>
              </select></label>
              <label>画面比例<select value={ratio} onChange={e => setRatio(e.target.value as typeof ratio)}>
                <option>9:16</option><option>16:9</option><option>1:1</option>
              </select></label>
              <label>生成模式<select value={quality} onChange={e => setQuality(e.target.value === 'standard' ? 'standard' : 'turbo')}>
                <option value="turbo">Turbo</option><option value="standard">标准版</option>
              </select></label>
            </fieldset>
            <p>1080p · 约 {seconds} 秒 · 每秒 {rate} 积分 · 预计 {seconds * rate} 积分</p>
            <Button disabled={run.isPending || query.isFetching} onClick={() => run.mutate({
              workItemId: selected.workItemId, versionId: selected.versionId, kind, ratio, quality,
            })}>{run.isPending ? '模拟生成中…' : '模拟生成口播视频'}</Button>
            {run.data && <p role="status">模拟完成 · {run.data.seconds} 秒 · 本次扣除 0 积分{look && <span> · {look}</span>}</p>}
            {run.isError && <p role="alert">模拟未完成，请刷新选题后再试。</p>}
          </>}
        </section>
      </div>}
  </main>;
}
