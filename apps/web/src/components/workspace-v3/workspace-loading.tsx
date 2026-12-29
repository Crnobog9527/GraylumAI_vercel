/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import Link from 'next/link';
import light from '@/components/design/light-tokens.module.css';
import styles from './workspace-v3.module.css';

export function WorkspaceLoading({ label = '正在读取工作区…' }: { label?: string }) {
  return <main className={styles.frame} data-testid="signed-in-shell">
    <span className="sr-only" role="status">{label}</span>
    <header className="flex h-14 items-center bg-white px-6 text-xl font-semibold" aria-hidden="true">Graylum</header>
    <div className={styles.body} aria-hidden="true">
      <div className={styles.sidebar}>
        <div className="m-3 h-10 rounded-lg bg-white/80" />
        <div className="mx-3 h-40 rounded-xl bg-white/80" />
      </div>
      <div className={styles.center}>
        <div className={styles.accountHeader}><div className="h-4 w-64 rounded bg-neutral-100" /></div>
        <div className={styles.pane}>
          <div className="mb-6 h-6 w-40 rounded bg-neutral-100" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {[0, 1, 2].map(i => <div key={i} className="h-32 rounded-xl bg-neutral-50" />)}
          </div>
        </div>
      </div>
    </div>
  </main>;
}

export function WorkspaceFailure({ message, fetching, retry }: {
  message: string; fetching?: boolean; retry: () => void;
}) {
  return <main className={`${light.light} ${styles.failed}`}>
    <p role="alert">{message}</p>
    <div>
      <button type="button" disabled={fetching} onClick={retry}>{fetching ? '正在读取…' : '重试'}</button>
      <Link prefetch={false} href="/app">回首页</Link>
    </div>
  </main>;
}
