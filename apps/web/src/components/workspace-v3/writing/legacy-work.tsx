/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useEffect, useRef, useState } from 'react';
import type { LegacyConfirm, LegacyPreview } from '@repo/api/src/shared/growth';
import { PLATFORMS } from '../platforms';
import s from './work-basis.module.css';

const reasons = {
  'legacy-platform': '原平台暂不支持分稿。', 'history-locked': '这件作品已有关联帖子或发布记录。',
  'plan-history': '这件作品已有计划或试验记录。', 'source-changed': '原来的定位依据已变化。',
  'unknown-title': '无法核实原题。', 'unknown-form': '无法核实原内容形式。',
  'content-history': '这件作品已有历史稿件。', 'conversation-history': '这件作品已有编辑记录或无法核实原对话。',
};
const forms = { article: '文字', image_text: '图文', video: '视频' };
type Props = {
  preview: LegacyPreview;
  readOnly: boolean;
  confirm: (input: LegacyConfirm) => Promise<{ workItemId: string }>;
  reload: () => Promise<LegacyPreview | { mapped: true; businessId: string; workItemId: string }>;
  openWork: (workItemId: string) => void;
};

export function LegacyWork(props: Props) {
  return <Review key={props.preview.businessId + ':' + props.preview.workItemId} {...props}/>;
}

function Review({ preview, readOnly, confirm, reload, openWork }: Props) {
  const [view, setView] = useState(preview);
  const [state, setState] = useState<'initial' | 'review' | 'retry' | 'stale' | 'mapped' | 'done'>('initial');
  const [busy, setBusy] = useState(false);
  const request = useRef<LegacyConfirm | null>(null);
  const sending = useRef(false);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (state !== 'initial') panel.current?.querySelector<HTMLElement>('[role=status], strong')?.focus();
  }, [state]);
  async function perform(refresh: boolean) {
    if (sending.current || (!refresh && (readOnly || view.reason))) return;
    sending.current = true;
    setBusy(true);
    try {
      if (refresh) {
        const next = await reload();
        if (next.businessId !== view.businessId || next.workItemId !== view.workItemId) throw new Error();
        if ('mapped' in next) {
          setState('mapped');
          return;
        }
        setView(next);
        setState('review');
      } else {
        request.current ??= { businessId: view.businessId, workItemId: view.workItemId, confirmed: true,
          requestId: crypto.randomUUID(), previewHash: view.previewHash };
        const result = await confirm(request.current);
        if (result.workItemId !== view.workItemId) throw new Error();
        setState('done');
      }
    } catch (error) {
      if (refresh || (error instanceof Error && /^GROWTH_(VERSION_CONFLICT|WORK_DELETED|NOT_FOUND|OFF|MEMBERSHIP_REQUIRED)$/.test(error.message))) {
        request.current = null;
        setState('stale');
      } else setState('retry');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  const name = Object.hasOwn(PLATFORMS, view.platform) ? PLATFORMS[view.platform as keyof typeof PLATFORMS].name : '原平台';
  return <section ref={panel} className={s.panel} aria-label="旧作接手" aria-busy={busy}>
    <header><h2>{view.originalTitle || '原题无法核实'}</h2>
      {state === 'initial' && !view.reason && <button onClick={() => setState('review')}>查看接手说明</button>}
    </header>
    {state === 'done' || state === 'mapped' ? <div className={s.message}>
      <p tabIndex={-1} role="status">{state === 'mapped' ? '这件作品已在另一处接手。' : '已接入平台分稿，尚未排期。'}
        {state === 'mapped' && view.plannedDate && `本页此前显示的计划日期为 ${view.plannedDate}，请重新核对。`}
        {state === 'done' && view.plannedDate && `原计划日期为 ${view.plannedDate}，请重新安排。`}</p>
      <button onClick={() => openWork(view.workItemId)}>进入平台分稿</button>
    </div>
      : view.reason ? <p>{reasons[view.reason]}请继续在原入口处理。</p>
        : state === 'initial' ? <p className={s.intro}>继续使用原入口，或确认后按平台分别起稿。</p>
          : state === 'stale' ? <div tabIndex={-1} role="status" className={s.message}>接手依据可能已变化，请重新核对。
            <button disabled={busy} onClick={() => perform(true)}>刷新状态</button></div>
            : <div className={s.detail}>
              <strong tabIndex={-1}>{name} · {forms[view.form as keyof typeof forms]}</strong>
              <p>确认后改用平台分稿。原对话没有历史消息，接手后将不能继续输入。共用稿和平台稿分别起稿。</p>
              {view.plannedDate && <p>原计划日期为 {view.plannedDate}。日期不会自动转成排期，接手后请重新安排。</p>}
              {state === 'retry' ? <div tabIndex={-1} role="status" className={s.message}>尚未确认接手结果。
                <button disabled={busy || readOnly} onClick={() => perform(false)}>重试原请求</button></div>
                : <footer><button disabled={busy} onClick={() => setState('initial')}>先不接手</button>
                  <button className={s.primary} disabled={readOnly || busy} onClick={() => perform(false)}>确认接手</button></footer>}
            </div>}
  </section>;
}
