'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronDown, ChevronLeft, Undo2 } from 'lucide-react';
import { OLD_WORKSPACE_PATH } from './global-menu';
import { PlatformSwitch } from './platform-switch';
import { canGoBackHere, workspaceHistory } from './workspace-history';
import { WorkspaceLink } from './workspace-link';
import { backTarget, pageName, WORKSPACE_TABS, type WorkspaceTab } from './workspace-pages';
import type { PlatformScope } from './workspace-types';
import { workspaceHref, type WorkspaceView } from './workspace-url';
import styles from './workspace-v3.module.css';

/**
 * The account's top row: back, which platform, its five pages, and the way back to the old workspace. The account's name is here only
 * on screens without the left column, and changes the account there.
 */
export function AccountHeader({ view, origin, sample, onOpenTab, onScope }: {
  view: WorkspaceView; origin: unknown; sample: boolean; onOpenTab: (tab: WorkspaceTab) => void; onScope: (scope: PlatformScope) => void;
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
      <h1 className={styles.accountName}>
        <button type="button" data-brand-button="" aria-haspopup="dialog" title="切换账号" onClick={() => workspaceHistory.openSheet('brands')}>
          <span>{brand.name}</span><ChevronDown size={14} aria-hidden="true" /></button>
      </h1>
      <PlatformSwitch platforms={platforms} scope={platform} onScope={onScope} />
      <i className={styles.divider} aria-hidden="true" />
      <nav aria-label="账号页面" className={styles.tabs}>
        {WORKSPACE_TABS.map(({ id }) => (
          <WorkspaceLink key={id} current={id === tab} href={workspaceHref({ businessId: brand.id, tab: id, platform })}
            onOpen={() => onOpenTab(id)}>{pageName(id, platform, platforms)}</WorkspaceLink>
        ))}
      </nav>
      <span className={styles.headerEnd}>
        {sample && <span className={styles.sample}>示例数据</span>}
        <Link prefetch={false} href={OLD_WORKSPACE_PATH} className={styles.oldVersion}><Undo2 size={14} aria-hidden="true" /><span>回到旧版</span></Link>
      </span>
    </div>
  );
}
