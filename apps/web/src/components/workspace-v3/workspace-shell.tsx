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
import { AccountRail } from './account-rail';
import { AccountSheets } from './account-sheets';
import { BottomTabs } from './bottom-tabs';
import { GlobalMenu } from './global-menu';
import { GoalsPage } from './goals-page';
import { PageBody } from './page-body';
import { SAMPLE_WORKSPACE } from './sample-data';
import type { PlatformId, PlatformScope, WorkspaceSummary } from './workspace-types';
import { useWorkspaceHistory, workspaceHistory } from './workspace-history';
import type { WorkspaceTab } from './workspace-pages';
import { viewFromCard, viewFromSearch, workspaceHref, type WorkspaceView } from './workspace-url';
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
function AccountArea({ view, origin, summary }: { view: WorkspaceView; origin: unknown; summary: WorkspaceSummary }) {
  const { brand, tab, platform } = view;
  const openTab = (next: WorkspaceTab) => workspaceHistory.open(
    workspaceHref({ businessId: brand.id, tab: next, platform }), { businessId: brand.id, tab, platform });
  // The same page seen differently: the address changes, the history does not grow.
  const show = (next: { tab: WorkspaceTab; platform: PlatformScope }) =>
    workspaceHistory.replace(workspaceHref({ businessId: brand.id, ...next }), { keepOrigin: true });
  const showScope = (scope: PlatformScope) => show({ tab, platform: scope });
  const cards = { brand, asOf: summary.asOf, scope: platform, onPick: (card: PlatformId) => show(viewFromCard({ tab, platform }, card)) };
  return (
    <div className={styles.body}>
      <AccountRail {...cards} onAll={() => showScope('all')} />
      <div className={styles.center}>
        <AccountHeader view={view} origin={origin} sample={summary.source === 'sample'} onOpenTab={openTab} onScope={showScope} />
        <main key={tab} className={styles.pane} data-workspace-pane="">
          {tab === 'goals' ? <GoalsPage {...cards} live={summary.source === 'live'} /> : <PageBody view={view} />}
        </main>
        <BottomTabs view={view} onOpenTab={openTab} />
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
        ? <AccountArea key={view.brand.id} view={view} origin={from} summary={summary} />
        : <main className={styles.pane}><p>还没有账号。先在旧版里完成定位，账号会出现在这里。</p></main>}
      <GlobalMenu open={sheet === 'menu'} />
      {view && <AccountSheets sheet={sheet} brands={summary.brands} brand={view.brand} onBrand={id => workspaceHistory.openFromSheet(
        workspaceHref({ businessId: id, tab: view.tab, platform: 'all' }), { businessId: view.brand.id, tab: view.tab, platform: view.platform })} />}
    </div>
  );
}
