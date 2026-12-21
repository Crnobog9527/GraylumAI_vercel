/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import s from './studio.module.css';

type Phase = 'idle' | 'asking' | 'recording' | 'preview';
const maxBytes = 200_000_000;
const release = (stream: MediaStream) => stream.getTracks().forEach(track => track.stop());

export function Rehearsal() {
  const [open, setOpen] = useState(false);
  const [photo, setPhoto] = useState(false);
  const [consent, setConsent] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState('');
  const video = useRef<HTMLVideoElement>(null);
  const cancel = useRef<() => void>(() => {});
  const min = photo ? 60 : 15;

  useEffect(() => {
    function leave() {
      cancel.current();
      setPhase('idle');
      setConsent(false);
      setOpen(false);
    }
    function visibility() { if (document.hidden) leave(); }
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', visibility);
      cancel.current();
    };
  }, []);

  async function start() {
    const player = video.current;
    if (!player || !consent || phase !== 'idle') return;
    setError('');
    setSeconds(0);
    setPhase('asking');
    let active = true;
    let recorder: MediaRecorder | undefined;
    let camera: MediaStream | undefined;
    let timer: number | undefined;
    let url: string | undefined;
    const chunks: Blob[] = [];
    let bytes = 0;
    const dispose = () => {
      if (!active) return;
      active = false;
      stop.current = () => {};
      window.clearInterval(timer);
      if (recorder?.state === 'recording') recorder.stop();
      if (camera) release(camera);
      player.pause();
      player.srcObject = null;
      player.removeAttribute('src');
      player.load();
      if (url) URL.revokeObjectURL(url);
      chunks.length = 0;
    };
    cancel.current = dispose;
    function fail(message: string) {
      if (!active) return;
      dispose();
      setPhase('idle');
      setError(message);
    }
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return fail('此浏览器不支持试录，请换用支持摄像头录制的浏览器。');
      camera = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: true });
      if (!active) return release(camera);
      const stream = camera;
      player.srcObject = stream;
      player.muted = true;
      await player.play();
      if (!active) return;
      const capture = new MediaRecorder(stream);
      recorder = capture;
      const interrupted = () => fail('录制中断，请检查设备后重试。');
      for (const track of stream.getTracks()) track.onended = interrupted;
      capture.onerror = interrupted;
      capture.ondataavailable = ({ data }) => {
        if (!active) return;
        bytes += data.size;
        if (bytes > maxBytes) return fail('录像超过 200 MB，请缩短时长后重试。');
        if (data.size) chunks.push(data);
      };
      const began = performance.now();
      let stoppedAt = 0;
      function finish() {
        if (capture.state !== 'recording') return;
        stoppedAt = performance.now();
        capture.stop();
      }
      capture.onstop = () => {
        if (!active) return;
        window.clearInterval(timer);
        release(stream);
        const duration = (stoppedAt - began) / 1000;
        if (!bytes || duration < min || duration > 600) return fail('录像时长不符合要求或没有内容，请重新试录。');
        url = URL.createObjectURL(new Blob(chunks, { type: capture.mimeType }));
        chunks.length = 0;
        player.srcObject = null;
        player.src = url;
        player.muted = false;
        setPhase('preview');
      };
      capture.start(1000);
      timer = window.setInterval(() => {
        const elapsed = Math.floor((performance.now() - began) / 1000);
        setSeconds(elapsed);
        if (elapsed >= 599) finish();
      }, 250);
      setPhase('recording');
      stop.current = finish;
    } catch { fail('无法开始录制，请检查摄像头和麦克风权限后重试。'); }
  }
  const stop = useRef<() => void>(() => {});
  function reset() {
    cancel.current();
    stop.current = () => {};
    setPhase('idle');
    setConsent(false);
    setError('');
  }
  return <section className={s.rehearsal}>
    <Button variant="outline" aria-expanded={open} onClick={() => { reset(); setOpen(!open); }}>
      {open ? '结束试录并清除预览' : '试录数字分身（可选）'}
    </Button>
    {open && <>
      <p>仅在本机预览，不上传、不训练。离开页面或切到后台会清除本次试录。</p>
      <fieldset disabled={phase !== 'idle'}>
        <label>试录方式<select value={photo ? 'photo' : 'twin'} onChange={e => { reset(); setPhoto(e.target.value === 'photo'); }}>
          <option value="twin">视频训练版</option><option value="photo">照片版</option>
        </select></label>
        <label className={s.agree}><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
          我已满 18 岁，出镜和说话的都是我本人，同意本机试录</label>
      </fieldset>
      <p>{photo ? '正脸对准镜头，先声明本人授权，再朗读一段示例文字，至少 60 秒。'
        : '全程正脸对准镜头，自然说话至少 15 秒，建议 2 分钟。正式训练另需本人授权。'}最长 10 分钟，文件不超过 200 MB。</p>
      <video ref={video} playsInline controls={phase === 'preview'} hidden={phase === 'idle'} aria-label="本机试录画面" />
      {phase === 'idle' ? <Button disabled={!consent} onClick={start}>开始试录</Button> : <>
        {phase === 'asking' && <p role="status">等待摄像头和麦克风授权…</p>}
        {phase === 'recording' && <Button disabled={seconds < min} onClick={() => stop.current()}>停止并预览（已录 {seconds} 秒）</Button>}
        <Button variant="outline" onClick={reset}>{phase === 'preview' ? '清除预览，重新试录' : '取消试录'}</Button>
      </>}
      {error && <p role="alert">{error}</p>}
    </>}
  </section>;
}
