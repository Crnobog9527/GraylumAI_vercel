/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useLayoutEffect, useState, type ReactNode } from 'react';
import styles from './platform-cards.module.css';

const steps = ['了解你', '诊断与平台对标', '定位与执行方案', '完整报告', '第一个月'];

export function PositionProgress({ children }: { children?: ReactNode }) {
  const [current, setCurrent] = useState<number | null>(null);
  useLayoutEffect(() => {
    const update = (e: Event) => setCurrent((e as CustomEvent<number | null>).detail);
    window.addEventListener('workspace-position-step', update);
    return () => window.removeEventListener('workspace-position-step', update);
  }, []);
  if (!current) return children ?? null;
  return <aside className={styles.rail} aria-label="定位进度">
    <b>梳理账号定位</b>
    <ol className={styles.progress}>
      {steps.map((title, index) => <li key={title} aria-current={current === index + 1 ? 'step' : undefined}>
        <span>{index + 1}</span>{title}
      </li>)}
    </ol>
  </aside>;
}
