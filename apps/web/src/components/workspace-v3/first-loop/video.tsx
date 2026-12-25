/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useEffect, useState } from 'react';

export type Recording = { id: string; contentVersionId: string; file: File; seconds: number };

export function fileIssue(file: Pick<File, 'type' | 'size'>) {
  if (!['video/mp4', 'video/webm'].includes(file.type)) return '请选择 MP4 或 WebM 视频。';
  if (!file.size || file.size > 200_000_000) return '文件为空或超过 200 MB，请重新选择。';
  return '';
}

export function playable(media: Pick<HTMLVideoElement, 'videoWidth' | 'videoHeight' | 'duration'>) {
  return media.videoWidth > 0 && media.videoHeight > 0 && Number.isFinite(media.duration) && media.duration > 0;
}

function Preview({ file, onReady, onFailure }: {
  file: File; onReady?: (seconds: number) => void; onFailure?: () => void;
}) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  if (!url) return null;
  return <video controls playsInline preload="auto" src={url} aria-label="自录成片预览"
    onError={onFailure} onLoadedData={({ currentTarget: video }) => {
      if (playable(video)) onReady?.(video.duration);
      else onFailure?.();
    }} />;
}

export function VideoStep({ version, saved, onBind }: {
  version: string; saved: Recording | null; onBind: (asset: Recording) => void;
}) {
  const [candidate, setCandidate] = useState<Recording | null>(null);
  const [issue, setIssue] = useState('');
  const active = candidate?.contentVersionId === version ? candidate : null;
  const preview = active ?? saved;
  return <section>
    <h2>自录成片</h2>
    <p>跳过分镜和口播。选择 MP4 或 WebM，最大 200 MB。仅保存在这台设备的浏览器里。</p>
    {saved && <p>{saved.contentVersionId === version ? '已绑定当前稿子' : '成片对应旧稿，请为新稿重新选择成片'}
      {' · '}{saved.file.name}</p>}
    <label>选择视频<input type="file" accept="video/mp4,video/webm" onChange={event => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;
      const message = fileIssue(file);
      setIssue(message);
      setCandidate(message ? null : { id: crypto.randomUUID(), file, contentVersionId: version, seconds: 0 });
    }} /></label>
    {preview && <Preview key={preview.id} file={preview.file}
      onFailure={() => {
        setIssue('视频无法播放，请检查后重新选择。');
        setCandidate(null);
      }}
      onReady={seconds => setCandidate(prev => prev?.id === preview.id ? { ...prev, seconds } : prev)} />}
    {issue && <p role="alert">{issue}</p>}
    {active && <button disabled={!active.seconds || !!issue} onClick={() => {
      onBind(active);
      setCandidate(null);
    }}>绑定到当前稿子</button>}
  </section>;
}
