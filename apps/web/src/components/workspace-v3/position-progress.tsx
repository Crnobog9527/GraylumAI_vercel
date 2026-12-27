/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useLayoutEffect, useState, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import styles from './platform-cards.module.css';

const steps = ['了解你', '诊断与平台对标', '定位与执行方案', '完整报告', '第一个月'];

export function PositionProgress({ children }: { children?: ReactNode }) {
  const [progress, setProgress] = useState<{ current: number; done: number } | null>(null);
  useLayoutEffect(() => {
    const update = (event: Event) => {
      const current = (event as CustomEvent<number | null>).detail;
      if (current === null) setProgress(null);
      else if (Number.isInteger(current) && current > 0 && current <= steps.length) {
        setProgress(old => ({ current, done: Math.max(old?.done ?? 0, current - 1) }));
      }
    };
    window.addEventListener('workspace-position-step', update);
    return () => window.removeEventListener('workspace-position-step', update);
  }, []);
  if (!progress) return children ?? null;
  return <aside className={styles.rail} aria-label="定位进度">
    <section className={styles.positionCard}>
      <header><small>第 1 / 6 段</small><b>想清楚做什么号</b></header>
      <div><b>先把定位聊清楚</b><small>{progress.done} / 5</small></div>
      <ol className={styles.progress}>
        {steps.map((title, index) => <li key={title} aria-current={progress.current === index + 1 ? 'step' : undefined}>
          <span data-done={index < progress.done}>{index < progress.done && <Check size={12} aria-label="已完成" />}</span>{title}
        </li>)}
      </ol>
    </section>
  </aside>;
}
