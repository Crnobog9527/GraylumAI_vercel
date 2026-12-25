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
  file: File; onReady?: (seconds: number) => void; onFailure?: (message: string) => void;
}) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  if (!url) return null;
  return <video controls playsInline preload="auto" src={url} aria-label="自录成片预览"
    onError={() => onFailure?.('视频无法播放，请检查后重新选择。')} onLoadedData={({ currentTarget: video }) => {
      if (playable(video)) onReady?.(video.duration);
      else onFailure?.(video.videoWidth && video.videoHeight
        ? '读不到视频时长，请换成 MP4 后重试。' : '视频无法播放，请检查后重新选择。');
    }} />;
}

export function VideoStep({ version, saved, onBind }: {
  version: string; saved: Recording | null; onBind: (asset: Recording) => void;
}) {
  const [candidate, setCandidate] = useState<Recording | null>(null);
  const [issue, setIssue] = useState('');
  // The parent reports a successful write through saved. A blocked or failed write leaves the selection intact.
  const active = candidate?.contentVersionId === version && candidate.id !== saved?.id ? candidate : null;
  const preview = active ?? saved;
  return <section>
    <h2>自录成片</h2>
    <p>跳过分镜和口播。选择 MP4 或 WebM，最大 200 MB。仅保存在这台设备的浏览器里。</p>
    {saved && <p>{saved.contentVersionId === version ? '已绑定当前稿子' : '成片对应旧稿，请核对后确认或重新选择'}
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
      onFailure={message => {
        setIssue(message);
        setCandidate(null);
      }}
      onReady={seconds => setCandidate(prev => prev?.id === preview.id ? { ...prev, seconds } : prev)} />}
    {issue && <p role="alert">{issue}</p>}
    {active && <button disabled={!active.seconds || !!issue} onClick={() => onBind(active)}>绑定到当前稿子</button>}
    {!active && saved && saved.contentVersionId !== version && !issue &&
      <button type="button" onClick={() => onBind({ ...saved, contentVersionId: version })}>成片就是现在这一版</button>}
  </section>;
}
