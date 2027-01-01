/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useState } from 'react';
import { trpc } from '@/trpc/client';
import type { GrantItem, GrantPage, ScopeEdit } from '@repo/api/src/shared/libraryGrants';
import { platformName } from '@/components/publish-monitor/labels';
import { ProductionImage } from './production-image';
import s from './my-documents.module.css';

export function DocumentGrants({reload}:{reload?:()=>void}) {
  const enabled = trpc.library.grantsOn.useQuery(undefined, {retry:false, gcTime:0});
  const [open, setOpen] = useState(false);
  if (!enabled.data || enabled.isError) return null;
  return <>
    {reload && <ProductionImage reload={reload} />}
    <details onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>管理自写文章、图片和成片的品牌与账号授权</summary>
      {open && <GrantList />}
    </details>
  </>;
}

function GrantList() {
  const [afterId, after] = useState<string>();
  const page = trpc.library.grantPage.useQuery({afterId}, {retry:false, gcTime:0, refetchOnWindowFocus:false});
  if (page.isError) return <button onClick={() => void page.refetch()}>读取失败，重试</button>;
  if (!page.data) return <p>正在读取授权…</p>;
  const {items,brands,more} = page.data;
  return <>
    <p>未归属的资料不会自动分配。品牌共用允许该品牌的全部账号使用。</p>
    {!items.length && <p>还没有可授权的资料。</p>}
    {items.map(item => <GrantRow key={item.id + '/' + item.revision} item={item} brands={brands}
      reload={() => void page.refetch()} />)}
    <div className={s.dialogActions}>
      {afterId && <button onClick={() => after(undefined)}>第一页</button>}
      {more && <button onClick={() => after(items.at(-1)?.id)}>下一页</button>}
    </div>
  </>;
}

function GrantRow({ item, brands, reload }: {item:GrantItem; brands:GrantPage['brands']; reload:()=>void}) {
  const [businessId, choose] = useState(item.businessId ?? '');
  const [mode, setMode] = useState(item.mode);
  const [targets, select] = useState(item.targets);
  const [notice, tell] = useState('');
  const [pending, keep] = useState<ScopeEdit>();
  const [busy, wait] = useState(false);
  const client = trpc.useUtils().client.library;
  const business = brands.find(b => b.id === businessId);
  const name = item.filename || (item.kind === 'video' ? '成片' : item.kind === 'image' ? '图片' : '文章') + ' ' + item.id.slice(0,6);
  const current = brands.find(b => b.id === item.businessId);
  const impact = '涉及 ' + item.drafts + ' 份当前平台稿、' + item.voices + ' 版文风。更改权限会让原素材引用失效，日历草案需要重新核对。';
  const unchanged = !item.archived && item.businessId === businessId && item.mode === mode &&
    (mode !== 'targets' || JSON.stringify(Object.keys(targets).sort()) === JSON.stringify(Object.keys(item.targets).sort()));
  const renew = unchanged && item.kind === 'document' && !item.reference && mode !== 'private';
  async function submit(operation?: 'detach' | 'archive') {
    if (busy) return;
    const edit: ScopeEdit = pending ?? {
      requestId:crypto.randomUUID(), id:item.id, version:item.version, revision:item.revision,
      businessId:operation ? item.businessId! : businessId, mode:operation ?? mode,
      targets:!operation && mode === 'targets' ? targets : {},
    };
    const scope = mode === 'shared' ? '品牌共用' : mode === 'private' ? '私有' :
      business?.accounts.filter(ac => targets[ac.id]).map(ac => platformName(ac.platform) + ' · ' + ac.name).join('、');
    if (!pending && !window.confirm((operation === 'archive' ? '归档「' + name + '」并停止使用？' :
      operation ? '撤回「' + name + '」的品牌和账号授权？' :
      '将「' + name + '」归到「' + business?.name + '」，范围为' + scope + '？') + '\n' + impact)) return;
    wait(true);
    tell('');
    try {
      const receipt = pending && await client.grantReceipt.query({requestId:edit.requestId});
      if (!receipt) await client.grantEdit.mutate(edit);
      keep(undefined);
      tell('已保存，正在刷新。');
      reload();
    } catch (error) {
      if (error instanceof Error && /^GROWTH_(?!UNAVAILABLE)/.test(error.message)) {
        keep(undefined);
        if (error.message === 'GROWTH_VERSION_CONFLICT') {
          tell('资料或权限已变化，正在重新读取。请核对后再次确认。');
          reload();
        } else tell('资料或权限已变化，请刷新后核对。');
      } else {
        keep(edit);
        tell('还没确认是否保存成功。重试时会先核对上一次的结果。');
      }
    } finally { wait(false); }
  }
  return <details className={s.segmentNav}>
    <summary>{item.archived && '已归档 · '}{name} · {current?.name ?? (item.businessId ? '原品牌不可用' : '未归属')}</summary>
    <p>{impact}</p>
    {item.reference && <p>这份资料已改为参考资料，不用于学习文风。改回自写后可调整范围。</p>}
    <fieldset disabled={busy || !!pending}>
      <fieldset disabled={item.reference}>
      <label>归属品牌 <select value={businessId} onChange={e => { choose(e.target.value); select({}); setMode('private'); }}>
        <option value="">选择品牌</option>
        {brands.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select></label>
      <label> 使用范围 <select value={mode} onChange={e => setMode(e.target.value as typeof mode)}>
        <option value="private">私有</option><option value="targets">指定账号</option><option value="shared">品牌共用</option>
      </select></label>
      {mode === 'targets' && business?.accounts.map(ac => <label key={ac.id}>
        <input type="checkbox" checked={targets[ac.id] === ac.platform} onChange={e => {
          const next = {...targets};
          if (e.target.checked) next[ac.id] = ac.platform;
          else delete next[ac.id];
          select(next);
        }}/> {platformName(ac.platform)} · {ac.name}
      </label>)}
      {renew && <p>当前内容版本：{item.version}。如果文章有更新，请在文字识别完成后重新确认授权。</p>}
      <button disabled={!business || (mode === 'targets' && !Object.keys(targets).length) || (unchanged && !renew)}
        onClick={() => void submit()}>{item.archived ? '恢复并确认授权' : renew ? '按原范围重新确认授权' : '确认授权'}</button>
      </fieldset>
      {item.businessId && !item.archived && <button onClick={() => void submit('archive')}>归档</button>}
      {item.businessId && <button onClick={() => void submit('detach')}>撤回授权</button>}
    </fieldset>
    {pending && <button disabled={busy} onClick={() => void submit()}>核对并重试</button>}
    {notice && <p role="status">{notice}</p>}
  </details>;
}
