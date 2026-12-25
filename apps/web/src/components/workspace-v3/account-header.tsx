'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronLeft, Undo2 } from 'lucide-react';
import { OLD_WORKSPACE_PATH } from './global-menu';
import { canGoBackHere, workspaceHistory } from './workspace-history';
import { WorkspaceLink } from './workspace-link';
import { backTarget, pageName, WORKSPACE_TABS, type WorkspaceTab } from './workspace-pages';
import { workspaceHref, type WorkspaceView } from './workspace-url';
import styles from './workspace-v3.module.css';

/** The account's top row: back, the account's name, its five pages, and the way back to the old workspace. */
export function AccountHeader({ view, origin, sample, onOpenTab }: {
  view: WorkspaceView; origin: unknown; sample: boolean; onOpenTab: (tab: WorkspaceTab) => void;
}) {
  const router = useRouter();
  const { brand, tab, platform } = view;
  const platforms = brand.platforms.map(account => account.platform);
  const back = backTarget({ origin, canGoBack: canGoBackHere(), tab, businessId: brand.id, platforms });
  const goBack = () => {
    if (back.to === 'history') workspaceHistory.back();
    else if (back.to === 'home') router.push('/app');
    else workspaceHistory.replace(workspaceHref({ businessId: brand.id, tab: 'goals', platform }), { keepOrigin: false });
  };
  return (
    <div className={styles.accountHeader}>
      <button type="button" className={styles.back} onClick={goBack}><ChevronLeft size={16} aria-hidden="true" />{back.label}</button>
      <i className={styles.divider} aria-hidden="true" />
      <h1 className={styles.accountName}>{brand.name}</h1>
      <nav aria-label="账号页面" className={styles.tabs}>
        {WORKSPACE_TABS.map(({ id }) => (
          <WorkspaceLink key={id} current={id === tab} href={workspaceHref({ businessId: brand.id, tab: id, platform })}
            onOpen={() => onOpenTab(id)}>{pageName(id, platform, platforms)}</WorkspaceLink>
        ))}
      </nav>
      <span className={styles.headerEnd}>
        {sample && <span className={styles.sample}>示例数据</span>}
        <Link prefetch={false} href={OLD_WORKSPACE_PATH} className={styles.oldVersion}><Undo2 size={14} aria-hidden="true" />回到旧版</Link>
      </span>
    </div>
  );
}
