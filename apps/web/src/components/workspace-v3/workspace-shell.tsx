'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import Link from 'next/link';
import light from '@/components/design/light-tokens.module.css';
import { LanguageSwitch } from '@/components/layout/LanguageSwitch';
import { GlobalHeader } from '@/components/opc/rail-view';
import { AccountAvatar } from '@/components/profile/AccountAvatar';
import { useCreditsBalance } from '@/hooks/use-credits';
import { accountDisplayName } from '@/lib/account-presentation';
import { trpc } from '@/trpc/client';
import { AccountHeader } from './account-header';
import { GlobalMenu } from './global-menu';
import { PageBody } from './page-body';
import { SAMPLE_WORKSPACE } from './sample-data';
import type { WorkspaceSummary } from './workspace-types';
import { useWorkspaceHistory, workspaceHistory } from './workspace-history';
import type { WorkspaceTab } from './workspace-pages';
import { viewFromSearch, workspaceHref, type WorkspaceView } from './workspace-url';
import styles from './workspace-v3.module.css';

/** The site's top bar with the user's credits and avatar at its right end. */
function TopBar() {
  const profile = trpc.user.getUserProfile.useQuery();
  const credits = useCreditsBalance();
  const initial = (accountDisplayName(profile) ?? '我').slice(0, 1);
  return (
    <GlobalHeader area="chat" onOpenNav={() => workspaceHistory.openSheet('menu')} end={(
      <div className={styles.topEnd}>
        <LanguageSwitch />
        <Link prefetch={false} href="/app/profile?tab=subscription" className={styles.credits}>
          {credits.status === 'ready' ? credits.credits : '—'} 积分</Link>
        <Link prefetch={false} href="/app/profile" aria-label="个人中心" className={styles.avatar}>
          <AccountAvatar url={profile.data?.avatar_url} initial={initial} className={styles.avatarImage} /></Link>
      </div>
    )} />
  );
}

/** One account's pages. Mounted anew for another brand, so nothing of the brand before it stays on the screen. */
function AccountArea({ view, origin, sample }: { view: WorkspaceView; origin: unknown; sample: boolean }) {
  const { brand, tab, platform } = view;
  const openTab = (next: WorkspaceTab) => workspaceHistory.open(
    workspaceHref({ businessId: brand.id, tab: next, platform }), { businessId: brand.id, tab, platform });
  return (
    <div className={styles.body}>
      <div className={styles.center}>
        <AccountHeader view={view} origin={origin} sample={sample} onOpenTab={openTab} />
        <main key={tab} className={styles.pane} data-workspace-pane=""><PageBody view={view} /></main>
      </div>
    </div>
  );
}

/**
 * WORKSPACE-V3 (unfinished): the new workspace's frame around an account's five pages. What it shows follows the address
 * (workspace-url.ts, workspace-history.ts). The data is a sample until the server's summary replaces it.
 */
export function WorkspaceShell({ summary = SAMPLE_WORKSPACE }: { summary?: WorkspaceSummary }) {
  const { search, from, sheet } = useWorkspaceHistory();
  const view = viewFromSearch(search, summary.brands);
  return (
    <div className={`${light.light} ${styles.frame}`} data-workspace-v3="">
      <TopBar />
      {view
        ? <AccountArea key={view.brand.id} view={view} origin={from} sample={summary.source === 'sample'} />
        : <main className={styles.pane}><p>还没有账号。先在旧版里完成定位，账号会出现在这里。</p></main>}
      <GlobalMenu open={sheet === 'menu'} />
    </div>
  );
}
