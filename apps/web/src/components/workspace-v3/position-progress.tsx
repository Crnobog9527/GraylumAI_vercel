/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useLayoutEffect, useState, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import styles from './platform-cards.module.css';

import { titles } from './position-start/canvas';
import s from './position-start/position.module.css';

const previewSteps = ['说说你的情况', '看能不能赚到钱、学谁', '定下账号怎么做', '看完整报告', '第一个月'];
type Progress = { current: number; done: number; simulation?: boolean };

export function PositionProgress({ children }: { children?: ReactNode }) {
  const [progress, setProgress] = useState<Progress | null>(null);
  useLayoutEffect(() => {
    const update = (event: Event) => setProgress((event as CustomEvent<Progress | null>).detail);
    window.addEventListener('workspace-position-step', update);
    return () => window.removeEventListener('workspace-position-step', update);
  }, []);
  if (!progress) return children ?? null;
  const steps = progress.simulation ? previewSteps : titles;
  return <aside className={styles.rail} aria-label="定位进度">
    <section className={styles.positionCard}>
      <header><small>第 1 / 6 段</small><b>想清楚做什么号</b>
        <span className={s.stages} aria-hidden="true">{Array.from({ length: 6 }, (_, i) => <i key={i}>
          {i === 0 && <span style={{ width: progress.done * 20 + '%' }} />}
        </i>)}</span>
      </header>
      <div><b>先把定位聊清楚</b><small>{progress.done} / 5</small></div>
      <ol className={styles.progress}>
        {steps.map((title, index) => <li key={title} aria-current={progress.current === index + 1 ? 'step' : undefined}>
          <span data-done={index < progress.done}>{index < progress.done && <Check size={12} aria-label="已完成" />}</span>{title}
        </li>)}
      </ol>
      <p className={s.after}>定稿以后，这里换成每天要做的事</p>
    </section>
  </aside>;
}
