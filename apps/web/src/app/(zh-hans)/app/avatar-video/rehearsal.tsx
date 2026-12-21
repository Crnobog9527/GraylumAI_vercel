/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';

type Phase = 'idle' | 'asking' | 'recording' | 'preview';
const maxBytes = 200_000_000;
const release = (stream: MediaStream) => stream.getTracks().forEach(track => track.stop());

export function Rehearsal({ enabled, photo, onNext, onReset, onBusy }: {
  enabled: boolean; photo: boolean; onNext: () => void; onReset: () => void; onBusy: (busy: boolean) => void;
}) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState('');
  const video = useRef<HTMLVideoElement>(null);
  const cancel = useRef<() => void>(() => {});
  const min = photo ? 60 : 15;

  const audio = useRef<HTMLAudioElement>(null);
  useLayoutEffect(() => () => cancel.current(), []);

  async function start() {
    const player = photo ? audio.current : video.current;
    if (!enabled || !player || phase !== 'idle') return;
    setError('');
    setSeconds(0);
    setPhase('asking');
    onBusy(true);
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
      onBusy(false);
    }
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return fail('此浏览器不支持试录，请换用支持录制的浏览器。');
      camera = await navigator.mediaDevices.getUserMedia({ video: photo ? false : { facingMode: 'user' }, audio: true });
      if (!active) return release(camera);
      const stream = camera;
      if (!photo) {
        player.srcObject = stream;
        player.muted = true;
        await player.play();
      }
      if (!active) return;
      const capture = new MediaRecorder(stream);
      recorder = capture;
      const interrupted = () => fail('录制中断，请检查设备后重试。');
      for (const track of stream.getTracks()) track.onended = interrupted;
      capture.onerror = interrupted;
      capture.ondataavailable = ({ data }) => {
        if (!active) return;
        bytes += data.size;
        if (bytes > maxBytes) return fail('录制超过 200 MB，请缩短时长后重试。');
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
        if (!bytes || duration < min || duration > 600) return fail('录制时长不符合要求或没有内容，请重新试录。');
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
    setPhase('idle');
    setError('');
    onBusy(false);
    onReset();
  }
  return <>
    {photo ? <audio ref={audio} controls hidden={phase !== 'preview'} aria-label="本机声音试听" />
      : <video ref={video} playsInline controls={phase === 'preview'} hidden={phase === 'idle'} aria-label="本机试录画面" />}
    {phase === 'idle' ? <Button disabled={!enabled} onClick={start}>开始试录</Button> : <>
      {phase === 'asking' && <p role="status">等待{photo ? '麦克风' : '摄像头和麦克风'}授权…</p>}
      {phase === 'recording' && <Button disabled={seconds < min} onClick={() => stop.current()}>停止并预览（已录 {seconds} 秒）</Button>}
      {phase === 'preview' && <Button onClick={onNext}>使用本次试录</Button>}
      <Button variant="outline" onClick={reset}>{phase === 'preview' ? '清除预览，重新试录' : '取消试录'}</Button>
    </>}
    {error && <p role="alert">{error}</p>}
  </>;
}
