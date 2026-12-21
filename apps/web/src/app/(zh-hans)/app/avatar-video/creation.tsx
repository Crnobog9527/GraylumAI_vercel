/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useEffect, useState } from 'react';
import { ArrowRight, Camera, Check, FolderOpen, Smartphone, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { LocalFile } from './local-file';
import { Formula, looks, Portrait } from './looks';
import { PhoneCode } from './phone-code';
import { Rehearsal } from './rehearsal';
import s from './creation.module.css';

type Step = 'intro' | 'material' | 'consent' | 'looks';
const sources = [['摄像头录制', Camera], ['手机录制', Smartphone], ['已有视频', FolderOpen]] as const;

function Material({ photo, change, next }: { photo: boolean; change: (value: boolean) => void; next: () => void }) {
  const [source, setSource] = useState(0);
  const [agree, setAgree] = useState(false);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const file = photo || source === 2;
  return <>
    <h2>选择创建方式</h2>
    <fieldset disabled={busy} aria-label="试录方式">
      {[false, true].map(value => <button key={String(value)} aria-pressed={photo === value}
        onClick={() => change(value)}>{value ? '照片版' : '视频训练版'}</button>)}
    </fieldset>
    {photo ? <p>选一张本人正脸照，再用麦克风朗读至少 60 秒，最长 10 分钟。动作由示例演示。</p> : <>
      <fieldset disabled={busy} aria-label="视频来源">
        {sources.map(([label, Icon], i) => <button key={label} aria-pressed={source === i}
          onClick={() => { setSource(i); if (source !== i) setReady(false); }}><Icon size={18} />{label}</button>)}
      </fieldset>
      {source === 1 && <div className={s.phone}>
        <PhoneCode />
        <small>勾选本人同意后，用前置摄像头试录。也可点「已有视频」选择相册素材，仅在手机预览。</small>
        <p>用手机扫码，在测试站登录后选择「开始创建」，直接用前置摄像头试录，或从「已有视频」选择相册素材。仅在手机预览，不同步到电脑。</p>
      </div>}
      <p>请独自正对镜头自然说话，保持收音清晰。15 秒至 10 分钟，建议 2 分钟，最大 200 MB。视频可同时提供外观、动作和音色。</p>
    </>}
    <label>
      <input type="checkbox" disabled={busy} checked={agree} onChange={e => { setAgree(e.target.checked); setReady(false); }} />
      我已满 18 岁，出镜和说话的都是我本人，同意在本机预览
    </label>
    {file && <div hidden={busy} className={s.files}>
      <LocalFile key={String(agree)} photo={photo} enabled={agree && !busy} onReady={setReady} />
    </div>}
    {photo && ready && <p>朗读提示：介绍自己和最近做的一件事，像平常聊天一样自然停顿。</p>}
    {!photo && source === 2 ? <Button disabled={!ready || !agree} onClick={next}>使用这段视频</Button>
      : <Rehearsal photo={photo} enabled={agree && (!photo || ready)} onBusy={setBusy} onNext={next}
        onReset={() => { setAgree(false); setReady(false); }} />}
  </>;
}

export function Creation({ onSelect }: { onSelect: (photo: boolean, look: string) => void }) {
  const [step, setStep] = useState<Step>('intro');
  const [photo, setPhoto] = useState(false);
  const [sample, setSample] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [look, setLook] = useState(0);
  useEffect(() => {
    function leave() {
      setStep('intro');
      setConfirmed(false);
    }
    function visibility() { if (document.hidden) leave(); }
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);

  function begin(example: boolean) {
    setPhoto(false);
    setConfirmed(false);
    setLook(0);
    setSample(example);
    setStep(example ? 'consent' : 'material');
  }
  if (step === 'intro') return <section className={s.intro}>
    <h2>创建你的数字分身</h2>
    <p>一段口播视频，或一张照片加一段录音，就能体验创建流程。</p>
    <Formula />
    <div className={s.actions}>
      <Button size="lg" onClick={() => begin(false)}>开始创建 <ArrowRight /></Button>
      <Button variant="ghost" onClick={() => begin(true)}>用示例体验</Button>
    </div>
  </section>;

  return <section className={s.panel}>
    <div className={s.bar}>
      <span>{step === 'material' ? '1 / 3　准备素材' : step === 'consent' ? '2 / 3　本人授权' : '3 / 3　我的数字分身'}</span>
      <Button variant="ghost" onClick={() => setStep('intro')}><X />退出并清除预览</Button>
    </div>
    {step === 'material' ? <>
      <p>仅在本机预览，不上传、不训练。进入下一步、离开页面或切到后台会清除素材。</p>
      <Material key={String(photo)} photo={photo} change={setPhoto} next={() => setStep('consent')} />
    </> : step === 'consent' ? <>
      <h2>本人授权演示</h2>
      <p>{sample ? '正在使用示例人物。' : '本机素材已清除，接下来只展示示例。'}
        {photo ? '照片版需要本人同意使用肖像和声音。' : '正式训练需本人另行在 HeyGen 授权页录制声明，已有视频也需要这一步。'}</p>
      <label><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
        我了解授权要求，本次仅模拟，不提交真实授权</label>
      <div className={s.actions}>
        <Button disabled={!confirmed} onClick={() => setStep('looks')}>模拟授权并创建</Button>
        <Button variant="outline" onClick={() => begin(false)}>重新选择素材</Button>
      </div>
    </> : <>
      <h2>我的数字分身</h2>
      <p role="status">{photo ? '照片版 · 模拟动作与音色' : '视频训练版 · 模拟学习动作与克隆音色'}。以下均为示例人物，不使用你的素材。</p>
      <div className={s.looks}>
        {looks.map((name, i) => <button key={name} aria-pressed={look === i} onClick={() => setLook(i)}>
          <Portrait look={i} smile /><span>{look === i && <Check size={16} />}{name}</span>
        </button>)}
      </div>
      <div className={s.actions}>
        <Button onClick={() => onSelect(photo, looks[look])}>使用这个外观，选口播稿 <ArrowRight /></Button>
        <Button variant="outline" onClick={() => begin(false)}>重新创建</Button>
      </div>
    </>}
  </section>;
}
