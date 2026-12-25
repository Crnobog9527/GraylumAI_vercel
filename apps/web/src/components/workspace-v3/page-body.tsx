/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { InterviewEntry } from './positioning/interview';
import { pageName } from './workspace-pages';
import type { WorkspaceView } from './workspace-url';
import styles from './workspace-v3.module.css';

/** The five pages are not built yet, and say so. Each of them is replaced by its own task. */
export function PageBody({ view }: { view: WorkspaceView }) {
  if (view.tab === 'goals' && view.brand.id === 'sample-bakery' && ['all', 'instagram'].includes(view.platform))
    return <InterviewEntry />;
  const name = pageName(view.tab, view.platform, view.brand.platforms.map(account => account.platform));
  return (
    <section className={styles.placeholder}>
      <h2>{name}</h2>
      <p>这一页还在制作，暂时没有内容。现有的功能都在旧版里，照常可用。</p>
    </section>
  );
}
