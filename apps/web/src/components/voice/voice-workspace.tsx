/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import { useRef, useState, type ReactNode } from 'react';
import { trpc } from '@/trpc/client';
import { PageSkeleton } from '@/components/ui/page-skeleton';
import { useDelayedRefresh } from '../workspace-v3/account-reads';
import { Conversations, previewOn } from '../assistant-preview/panel';
import { VoiceCoach } from './voice-coach';
import { SelectedVoice } from './selected-voice';
import styles from './my-voice.module.css';

type Props = {children:ReactNode;onOpenDocuments:()=>void};
export function VoiceWorkspace(props:Props) {
  return previewOn ? <PreviewAccess {...props}/> : <Workspace {...props}/>;
}

function PreviewAccess(props:Props) {
  const fresh={retry:false,refetchOnMount:'always',refetchOnWindowFocus:'always'} as const;
  const access=trpc.firstLoop.access.useQuery(undefined,fresh);
  const delayed=useDelayedRefresh(access);
  const actor=access.isFetchedAfterMount && (!access.isError || delayed) && access.data?.localSimulation ? access.data.actor : undefined;
  if(!access.isFetchedAfterMount) return <p>正在核对文风权限…</p>;
  if(access.isError && !delayed) return <button onClick={()=>void access.refetch()}>重试核对文风权限</button>;
  return <Workspace key={actor} actor={actor} {...props}/>;
}

function Workspace({children,onOpenDocuments,actor}:Props & {actor?:string}) {
  const query = trpc.voice.selection.useQuery(undefined,{gcTime:0,retry:false,refetchOnMount:'always'});
  const delayed=useDelayedRefresh(query);
  const client = trpc.useUtils().client.voice;
  const held = useRef<{key:string; requestId:string} | null>(null);
  const [starting,wait] = useState(false);
  const [failed,fail] = useState(false);

  type Write = Parameters<typeof client.selectionApply.mutate>[0];
  async function save(input:Write) {
    const key = JSON.stringify({...input,requestId:null});
    const retry = held.current?.key === key;
    const requestId = retry ? held.current!.requestId : input.requestId;
    const command = {...input,requestId};
    held.current = {key,requestId};
    try {
      if (!retry || !await client.selectionReceipt.mutate(command)) await client.selectionApply.mutate(command);
    } catch (error) {
      if (error instanceof Error && /^(VOICE_(?!UNAVAILABLE)|GROWTH_MEMBERSHIP_REQUIRED)/.test(error.message)) {
        held.current = null;
        if (/STALE|REVISION_CONFLICT|VERSION_GONE|PENDING_RESULT/.test(error.message)) await query.refetch();
        throw error;
      }
      if (!await client.selectionReceipt.mutate(command)) throw error;
    }
    held.current = null;
    await query.refetch();
  }
  async function start() {
    wait(true);
    fail(false);
    try { await save({kind:'start',requestId:crypto.randomUUID()}); }
    catch { fail(true); }
    finally { wait(false); }
  }
  if (query.isPending || (actor && !query.isFetchedAfterMount)) return <PageSkeleton compact rows={3} label="我的文风读取中" />;
  if (!query.data || (query.isError && !(actor && delayed))) return <button onClick={()=>void query.refetch()}>文风读取失败，重试</button>;
  if (!query.data.active) return children;
  const state = query.data.state;
  if (state?.latest?.mode==='legacy' && state.latest.status==='draft') return <>
    <p className={styles.note}>旧版文风草稿待确认，请重新打开我的文风处理。</p>
    {children}
  </>;
  if (!state) return <>
    {actor && <Conversations><VoiceCoach actor={actor} brand="personal" source="empty"/></Conversations>}
    <section className={styles.panel}>
    <h2>按选定文章学文风</h2>
    <p>首次使用需要建立个人会话，用来核对文章的授权。不会发送消息或扣积分。</p>
    <button className={styles.primary} disabled={starting} onClick={()=>void start()}>
      {starting ? '正在准备…' : failed ? '核对并重试' : '开始选文章'}
    </button>
    {failed && <p role="alert">未能确认结果，请重试。</p>}
  </section></>;
  return <>
    <div className={styles.actions}>
      <button onClick={onOpenDocuments}>前往资料管理文章授权</button>
      <button disabled={query.isFetching} onClick={()=>void query.refetch()}>{query.isFetching ? '读取中…' : '重新读取授权'}</button>
    </div>
    <SelectedVoice actor={actor} scopeKey={actor ?? "personal"} state={{...state,
      history:state.history.filter(v=>v.mode==='selected')}}
      accountNames={Object.assign({},...state.brands.map(b=>b.accounts))}
      preview={(chosen,businessId)=>client.selectionPreview.mutate({chosen,businessId})}
      submit={(action,revision)=>save({...action,revision,requestId:crypto.randomUUID()})}
      compare={v=>({
        original:'今天想和大家分享我的练习方法。',
        rewrite:v.profile?.tone.includes('问句') ? '我今天怎么练的？一起来看看。' : '今天，聊聊我怎么练。',
        shorter:v.profile?.tone.includes('问句') ? '今天怎么练？' : '聊聊练习。',
      })}/>
  </>;
}
