/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useEffect, useRef, useState } from 'react';
import { FileImage, FileVideo } from 'lucide-react';
import { Button } from '@/components/ui/button';
import s from './creation.module.css';

export function LocalFile({ photo, enabled, onReady }: { photo: boolean; enabled: boolean; onReady: (ready: boolean) => void }) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  function clear(message = '') {
    setUrl('');
    onReady(false);
    setError(message);
  }
  function select(files: FileList | null) {
    if (!enabled || !files?.length) return;
    if (files.length !== 1) return clear('请一次只选一个文件。');
    const file = files[0];
    const allowed = photo ? ['image/jpeg', 'image/png'] : ['video/mp4', 'video/webm'];
    if (!allowed.includes(file.type)) return clear(photo ? '请选择 JPG 或 PNG 照片。' : '请选择 MP4 或 WebM 视频，MOV 请先转为 MP4。');
    if (!file.size || file.size > (photo ? 32 : 200) * 1_000_000) return clear('文件为空或超过大小限制。');
    clear();
    setUrl(URL.createObjectURL(file));
  }
  return <>
    <input ref={picker} type="file" hidden disabled={!enabled} aria-label={photo ? '本人照片' : '口播视频文件'}
      accept={photo ? 'image/jpeg,image/png' : 'video/mp4,video/webm'}
      onChange={e => { select(e.currentTarget.files); e.currentTarget.value = ''; }} />
    {!url ? <button type="button" className={s.drop} aria-disabled={!enabled}
      onClick={() => { if (enabled) picker.current?.click(); }}
      onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); select(e.dataTransfer.files); }}>
      {photo ? <FileImage /> : <FileVideo />}
      {photo ? '拖入或选择正脸照片' : '拖入或选择口播视频'}
      <small>{photo ? 'JPG / PNG · 最大 32 MB' : 'MP4 / WebM · 最大 200 MB'}</small>
    </button> : <>
      {photo ?
        /* A temporary blob must stay in this browser, including during image decoding. */
        <img src={url} alt="本机照片预览" onLoad={() => onReady(true)} onError={() => clear('照片无法读取，请重新选择。')} />
        : <video key={url} src={url} controls playsInline preload="metadata" aria-label="本机口播视频预览"
          onError={() => clear('视频无法播放，请检查编码后重新选择。')}
          onLoadedMetadata={({ currentTarget: v }) => {
            const edge = Math.max(v.videoWidth, v.videoHeight);
            if (!Number.isFinite(v.duration) || v.duration < 15 || v.duration > 600) return clear('请选择时长为 15 秒至 10 分钟的视频。');
            if (edge < 640 || edge > 4096) return clear('视频长边应为 640 至 4096 像素。');
            onReady(true);
          }} />}
      <Button variant="outline" onClick={() => clear()}>清除并重新选择</Button>
    </>}
    {error && <p role="alert">{error}</p>}
  </>;
}
