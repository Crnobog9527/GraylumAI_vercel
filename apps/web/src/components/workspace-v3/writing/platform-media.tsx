/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { CanvasCommand, CanvasData } from '@repo/api/src/shared/growth';
import type { GrantPage } from '@repo/api/src/shared/libraryGrants';
import { isSignedStorageUrl } from '@/lib/library-documents/signed-url';
import { PLATFORMS } from '../platforms';
import { keyOf, type Asset, type CanvasIO, type Target } from './platform-data';
import { type createThumbnailCache, loadThumbnail } from './thumbnail-queue';
import s from './platform.module.css';

export function prepareMedia(input: Extract<CanvasCommand, {op:'save'}>) {
  const assets: Asset[] = input.assets ?? [];
  const pending = assets.flatMap(item => item.grant ? [item.grant] : []);
  if (!assets.some(item => item.grant || item.label)) return;
  const labels = pending.map(item => item.name).join('、');
  if (pending.length && !window.confirm('将「' + labels + '」归到' + pending[0].destination + '，并保存平台稿？')) return false;
  const claims = pending.map(({id,version,revision}) => ({id,version,revision}));
  const command = {...input, assets:assets.map(asset => {
    const copy = {...asset};
    delete copy.grant;
    delete copy.label;
    return copy;
  })};
  return { command, claims, confirmed:true as const };
}

type Thumbnails = ReturnType<typeof createThumbnailCache>;

export function MediaPreview({ io, thumbnails, asset, video, name }: {
  io: NonNullable<CanvasIO['media']>; thumbnails: Thumbnails; asset: Asset; video: boolean; name: string;
}) {
  const { id, version, accessRevision, grant } = asset;
  const key = [id, version, accessRevision, grant?.revision].join(':');
  const placeholder = useRef<HTMLSpanElement>(null);
  const [attempt, start] = useState(0);
  const [url, setUrl] = useState<string>();
  const playback = useRef({ time: 0, paused: false, rate: 1, muted: false, volume: 1, retriedAt: 0 });
  const [failed, fail] = useState(false);
  const play = useEffectEvent(() => io.preview(id, true));
  const thumbnail = useEffectEvent(() => thumbnails.get(key, () => io.preview(id, false)));
  useEffect(() => {
    if (!attempt) {
      if (video || !placeholder.current) return;
      const observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) start(1);
      }, { rootMargin: '180px' });
      observer.observe(placeholder.current);
      return () => observer.disconnect();
    }
    let active = true;
    const preview = video ? play().then(result => {
      if (!('url' in result) || !isSignedStorageUrl(result.url)) throw new Error('LIBRARY_STORAGE_UNAVAILABLE');
      return result.url;
    }) : loadThumbnail(() => thumbnail(), () => active);
    preview.then(result => {
      if (active && result) setUrl(result);
    }).catch(() => {
      if (active) fail(true);
    });
    return () => { active = false; };
  }, [attempt, key, video]);

  if (!attempt && !video) return <span ref={placeholder} className={s.thumbnail} />;
  if (!attempt || failed) return <button type="button" onClick={() => {
    setUrl(undefined);
    if (!video) thumbnails.forget(key);
    playback.current.retriedAt = 0;
    fail(false);
    start(n => n + 1);
  }}>{failed ? '预览失败，重试' : '播放'} {name}</button>;
  if (!url) return <small className={video ? undefined : s.thumbnail}>读取预览中…</small>;
  if (video) return <video className={s.player} aria-label={name} controls playsInline src={url}
    onPlay={() => { playback.current.paused = false; }}
    onPause={({ currentTarget: player }) => {
      if (!player.error && !player.ended) playback.current.paused = true;
    }}
    onSeeking={({ currentTarget }) => { playback.current.time = currentTarget.currentTime; }}
    onLoadedMetadata={({ currentTarget: player }) => {
      const saved = playback.current;
      player.muted = saved.muted;
      player.volume = saved.volume;
      player.playbackRate = saved.rate;
      if (saved.time) player.currentTime = saved.time;
      if (!saved.paused) void player.play().catch(() => { /* Native controls remain available. */ });
    }}
    onError={({ currentTarget: player }) => {
      const saved = playback.current;
      if (player.readyState >= 1) {
        if (!player.seeking) saved.time = player.currentTime;
        saved.rate = player.playbackRate;
        saved.muted = player.muted;
        saved.volume = player.volume;
      }
      // A later range request may outlive the 60s link. Bound retries even if playback briefly resumes.
      const now = Date.now();
      if (now - saved.retriedAt < 30_000) return fail(true);
      saved.retriedAt = now;
      setUrl(undefined);
      start(n => n + 1);
    }} />;
  return <img className={s.thumbnail} src={url} alt={name} referrerPolicy="no-referrer" onError={() => fail(true)} />;
}

export function MediaPicker({ data, target, io, thumbnails, assets, update }: {
  thumbnails: Thumbnails;
  data:CanvasData; target:Target; io:NonNullable<CanvasIO['media']>; assets:Asset[]; update:(next:Asset[])=>void;
}) {
  const [page, show] = useState<GrantPage>();
  const [busy, wait] = useState(false);
  const [error, warn] = useState('');
  const video = target.form === 'video';
  const kind = video ? '成片' : '图片';
  const brand = page?.brands.find(row => row.id === data.businessId);
  const account = brand?.accounts.find(row => row.id === target.accountId && row.platform === target.platform);
  const destination = brand && account && '品牌「' + brand.name + '」，允许' + PLATFORMS[target.platform].name + ' 账号「' + account.name + '」使用';
  async function read(afterId?:string) {
    wait(true);
    warn('');
    try {
      const next = await io.page({...keyOf(data),targetId:target.targetId,afterId});
      show(next);
    } catch {
      thumbnails.clear();
      show(undefined);
      warn('暂时无法读取素材，请核对账号后重试。');
    } finally { wait(false); }
  }
  return <div className={s.list}>
    <div className={s.buttons}>
      <button disabled={busy} onClick={() => void read()}>{busy ? '读取中…' : page ? '回到第一页' : '选' + kind}</button>
      {page?.more && <button disabled={busy} onClick={() => void read(page.items.at(-1)?.id)}>下一页</button>}
      {page && <button disabled={busy} onClick={() => {
        thumbnails.clear();
        show(undefined);
      }}>收起</button>}
    </div>
    {error && <p role="alert">{error}</p>}
    {page && !destination && <p>平台账号已变化，请刷新后重新选择。</p>}
    {destination && page && <>
      <small>选择未归属的{kind}后，保存时需确认归到{destination}。</small>
      <small>想在其他平台使用同一份素材，请在「我的文档」的授权管理里勾选对应账号。</small>
      {!page.items.length && <p>暂无可用的{kind}，可先保存草稿。</p>}
      <div className={s.buttons}>{page.items.map(item => {
        const name = item.filename || kind + ' ' + item.id.slice(0,6);
        const unclaimed = !item.businessId;
        const asset: Asset = {
          id:item.id, version:item.version, accessRevision:item.accessRevision + (unclaimed ? 1 : 0),
          source:'library', order:video ? 1 : assets.length+1, usage:video ? 'finished_video' : 'slide',
          accountId:target.accountId, platform:target.platform, label:name,
          ...(unclaimed && {grant:{name,destination,id:item.id,version:item.version,revision:item.revision}}),
        };
        return <div className={s.list} key={[item.id, item.version, item.accessRevision, item.revision].join(':')}>
          <MediaPreview io={io} thumbnails={thumbnails} asset={asset} video={video} name={name} />
          <button disabled={busy || assets.length >= 20 || assets.some(a => a.id === item.id)}
            onClick={() => update(video ? [asset] : [...assets,asset])}>
            {video && assets.length ? '替换为' : '选择'} {name} · {unclaimed ? '未归属' : '已授权'}
          </button>
        </div>;
      })}</div>
    </>}
  </div>;
}
