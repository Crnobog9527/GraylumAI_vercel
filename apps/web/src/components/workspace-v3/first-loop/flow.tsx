/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { decideOpening, NextOpening, OpeningStep } from './decision';
import { DraftSteps, matchesPackaging } from './draft';
import { sampleFile } from './exercise-file';
import { confirmSimulation, mockMetrics, mockReceipt, PublishStep } from './publish';
import { businessId, goal, plan, type Exercise } from './sample';
import { takeTopic, TopicStep } from './topic';
import { VideoStep, type Recording } from './video';
import { ReviewStep, trialWatch } from './watch';
import s from './flow.module.css';

const id = () => crypto.randomUUID();
const at = () => new Date().toISOString();
const first = plan.slots[0]!;
const next = plan.slots[1]!;

export function Flow({ actor }: { actor: string }) {
  const [data, setData] = useState<Exercise | null>(null);
  const [issue, setIssue] = useState('');
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const dirty = useRef(new Set<HTMLFormElement>());

  useEffect(() => {
    let live = true;
    sampleFile(actor).then(value => {
      if (live) setData(value);
    }).catch(() => { if (live) setIssue('无法读取本机样例，请允许浏览器存储后刷新。'); });
    const warn = (event: BeforeUnloadEvent) => {
      if (dirty.current.size || busy.current) {
        event.preventDefault();
        event.returnValue = true;
      }
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      live = false;
      window.removeEventListener('beforeunload', warn);
    };
  }, [actor]);

  const save = useCallback(async (patch: Partial<Exercise>, source: 'form' | 'automatic' | 'action' = 'action') => {
    if (!data || busy.current) return;
    if (source === 'action' && dirty.current.size) {
      setIssue('请先保存或放弃其他正在编辑的内容。');
      return;
    }
    busy.current = true;
    setPending(true);
    setIssue('');
    try {
      const saved = await sampleFile(actor, { ...data, ...patch });
      // Submit capture already refused a second dirty form. A receipt never commits draft edits.
      if (source === 'form') dirty.current.clear();
      setData(saved);
    } catch (error) {
      setIssue(error instanceof Error && error.message === 'VERSION_CONFLICT'
        ? '另一页已修改这条作品。请先复制未保存的文字，再刷新核对。'
        : '保存失败，请检查浏览器存储空间后重试。');
    } finally {
      busy.current = false;
      setPending(false);
    }
  }, [actor, data]);

  const sim = data?.sim;
  const replay = useCallback((automatic: boolean) => {
    if (!sim) return;
    void save({ sim: mockReceipt(sim, sim.providerId, at(), sim.publication.postId ?? id()) }, automatic ? 'automatic' : 'action');
  }, [sim, save]);

  useEffect(() => {
    if (sim?.publication.state !== 'unknown' || pending || issue) return;
    const timer = window.setTimeout(() => replay(true), 1800);
    return () => window.clearTimeout(timer);
  }, [sim, pending, issue, replay]);

  if (!data) return <p role="status">{issue || '正在读取本机样例…'}</p>;
  const { topic, draft, recording, watch, decision, second, workItemId } = data;
  const script = draft.script && draft.packaging?.topic === topic && matchesPackaging(draft.packaging, draft.script)
    ? draft.script : null;
  const ready = script && recording?.contentVersionId === script.id ? { script, asset: recording } : null;
  const selectedTopic = second ? data.nextTopic : topic;
  const selectedDraft = second ? data.nextDraft : draft;

  function choose(value: string) {
    if (second) return void save({ nextTopic: value }, 'form');
    if (workItemId) return void save({ topic: value }, 'form');
    const result = takeTopic(plan, { businessId, slotId: first.id, revision: first.revision,
      workItemId: id(), requestId: id(), positioned: !!plan.goals[0]?.positioningVersionId, canProduce: true });
    if (result.kind !== 'take') return setIssue('计划已变化，请刷新后再试。');
    void save({ topic: value, workItemId: result.command.workItemId }, 'form');
  }

  return <main className={s.page}>
    <article>
      <header>
        <a href="/app/workspace?business=sample-bakery&tab=works&platform=instagram">‹ 返回作品</a>
        <span>本机模拟 · 不外发</span>
      </header>
      <h1>{second ? '第二条' : '第一条'} · 阿宁的私房烘焙</h1>
      <p>Instagram · 第 1 周（12 月 26 日至 1 月 1 日）· 目标 1,200 次播放</p>
      <p>已确认定位和计划的示例。只用测试素材，草稿和视频保存在此浏览器，清除站点数据后无法恢复。</p>
      <div className={s.status} aria-live="polite">
        {issue ? <strong role="alert">{issue}</strong> : pending ? '正在保存…' : data.revision ? '已保存到本机' : '先试一个变化 · 先呈现结果'}
      </div>
      <fieldset disabled={pending}
        onInput={event => {
          const field = event.target;
          if ((field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && field.form) {
            field.setCustomValidity('');
            const fields = field.form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input,textarea');
            if (Array.from(fields).some(el => el.value !== el.defaultValue)) dirty.current.add(field.form);
            else dirty.current.delete(field.form);
          }
        }}
        onResetCapture={event => {
          if (event.target instanceof HTMLFormElement) {
            dirty.current.delete(event.target);
            event.target.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input,textarea').forEach(el => el.setCustomValidity(''));
            setIssue('');
          }
        }}
        onSubmitCapture={event => {
          if (!(event.target instanceof HTMLFormElement)) return;
          const form = event.target;
          const fields = form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input,textarea');
          for (const field of fields) {
            if (field.value.trim()) continue;
            field.setCustomValidity('请填写内容，不能只有空格。');
            field.reportValidity();
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          if (Array.from(dirty.current).some(other => other !== form)) {
            setIssue('请先放弃另一处编辑，再保存当前内容。');
            event.preventDefault();
            event.stopPropagation();
            return;
          }
        }}>
        {issue && sim?.publication.state === 'unknown' && <button onClick={() => replay(true)}>重新核对回执</button>}
        {second && sim && decision && <>
          <button onClick={() => save({ second: false })}>返回第一条</button>
          <NextOpening slot={next} source={sim.publication} title={sim.frozen.script.title} decision={decision} />
        </>}
        <TopicStep key={String(second) + selectedTopic} slot={second ? next : first} topic={selectedTopic} onChoose={choose} />
        {selectedTopic && <DraftSteps key={JSON.stringify([second, selectedTopic, selectedDraft.packaging, selectedDraft.script?.id])}
          topic={selectedTopic} draft={selectedDraft}
          onSave={value => save(second ? { nextDraft: value } : { draft: value }, 'form')} />}
        {!second && <>
          {sim && data.publishedVideo && <details>
            <summary>查看已锁定的自录成片</summary>
            <FrozenVideo recording={data.publishedVideo} />
          </details>}
          {script && <VideoStep key={script.id} version={script.id} saved={recording} onBind={asset => save({ recording: asset })} />}
          <PublishStep key={ready?.asset.id ?? 'none'} ready={ready} sim={sim ?? null} goal={goal}
            onConfirm={() => {
              if (!ready || !workItemId || sim) return;
              const job = confirmSimulation(ready, { workItemId, businessId, requestId: id(), jobId: id(), publicationId: id() });
              void save({ sim: job, publishedVideo: recording });
            }}
            onReplay={() => replay(false)}
            onMetrics={() => sim?.publication.postId && save({ sim: mockMetrics(sim, sim.publication.postId) })} />
          {sim && sim.views !== null && data.publishedVideo && <>
            <ReviewStep watch={watch} onWatch={() => {
              if (data.publishedVideo) void save({ watch: trialWatch(sim.publication, data.publishedVideo, watch, id(), at()) });
            }} />
            {watch?.state === 'simulated' && <OpeningStep next={next} decision={decision}
              onOpen={() => save({ second: true })}
              onDecide={choice => {
                if (decision) return;
                const slots = [{ ...first, workItemId, state: 'taken' as const }, next];
                const result = decideOpening({ ...plan, slots }, sim.publication, next,
                  { businessId, decision: choice, requestId: id(), asOf: watch.confirmedAt });
                void save({ decision: result });
              }} />}
          </>}
        </>}
      </fieldset>
    </article>
  </main>;
}

function FrozenVideo({ recording }: { recording: Recording }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    const url = URL.createObjectURL(recording.file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [recording.file]);
  return src ? <video aria-label="发布时的成片" controls playsInline preload="none" src={src} /> : null;
}
