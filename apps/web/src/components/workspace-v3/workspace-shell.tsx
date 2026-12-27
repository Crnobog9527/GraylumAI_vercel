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
import { PositionProgress } from './position-progress';
import { AccountRail } from './account-rail';
import { AccountSheets } from './account-sheets';
import { BottomTabs } from './bottom-tabs';
import { libraryHrefForView } from './library-route';
import { GlobalMenu } from './global-menu';
import { GoalsPage } from './goals-page';
import { PositionEdits } from './position-start/edits';
import { PositionStart } from './position-start';
import { GoalCanvas } from './goal-canvas';
import { WritingCanvas } from './writing';
import { DeliveryCanvas } from './delivery';
import type { LoopPageProps } from './loop-page';
import { PageBody } from './page-body';
import type { GrowthSummary } from '@repo/api/src/shared/growth';
import type { PlatformId, PlatformScope, WorkspaceSummary } from './workspace-types';
import { useWorkspaceHistory, workspaceHistory } from './workspace-history';
import type { WorkspaceTab } from './workspace-pages';
import { calendarDate, viewFromCard, viewFromSearch, workspaceHref, WORKSPACE_PATH, type WorkspaceView } from './workspace-url';
import styles from './workspace-v3.module.css';

/** The site's top bar with the user's credits and avatar at its right end. */
function TopBar({ libraryHref, chatHref }: { libraryHref: string; chatHref: string }) {
  const profile = trpc.user.getUserProfile.useQuery();
  const credits = useCreditsBalance();
  const initial = (accountDisplayName(profile) ?? '我').slice(0, 1);
  return (
    <GlobalHeader chatHref={chatHref} libraryHref={libraryHref} area="chat" onOpenNav={() => workspaceHistory.openSheet('menu')} end={(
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

function LiveAccount({ view, origin }: { view: WorkspaceView; origin: unknown }) {
  const businessId = view.brand.id;
  const membership = trpc.user.getEntitlements.useQuery(undefined, {
    refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false,
  });
  const paid = membership.isFetchedAfterMount && !membership.isError && ['pro', 'gold'].includes(membership.data?.level ?? '');
  const query = trpc.growth.summary.useQuery({ businessId }, {
    refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false,
  });
  if (membership.isError) return <main className={styles.pane}>
    <p role="alert">暂时无法核对会员资格。<button onClick={() => void membership.refetch()}>重试</button></p>
  </main>;
  if (!membership.isFetchedAfterMount) return <main className={styles.pane} role="status">正在核对会员资格…</main>;
  if (query.isError || (query.data && query.data.businessId !== businessId)) {
    return <main className={styles.pane}><p role="alert">暂时读不到当前账号的计划。
      <button type="button" onClick={() => void query.refetch()}>重试</button></p></main>;
  }
  if (!query.isFetchedAfterMount || !query.data) return <main className={styles.pane} role="status">正在读取目标和计划…</main>;
  return <AccountArea view={view} origin={origin} paid={paid} facts={query.data} />;
}

function LoopPage(props: LoopPageProps) {
  switch (props.view.tab) {
    case 'goals': return <GoalCanvas {...props} />;
    case 'topics':
    case 'works': return <WritingCanvas {...props} />;
    case 'schedule':
    case 'review': return <DeliveryCanvas {...props} />;
  }
}

/** One account's pages. Mounted anew for another brand, so nothing of the brand before it stays on the screen. */
function AccountArea({ view, origin, facts, paid }: {
  view: WorkspaceView; origin: unknown; facts?: GrowthSummary; paid?: boolean;
}) {
  const { search } = useWorkspaceHistory();
  const { brand, tab, platform } = view;
  const params = new URLSearchParams(search);
  const selected = params.get('slot');
  const scheduleDate = tab === 'schedule' ? calendarDate(params.get('date')) : null;
  const slotId = facts?.slots.find(slot => slot.id === selected && (slot.state === 'open' || slot.state === 'taken')
    && (platform === 'all' || slot.platforms.includes(platform)))?.id ?? null;
  const openTab = (next: WorkspaceTab, target?: string | null, targetPlatform: PlatformScope = platform, date?: string | null) => workspaceHistory.open(
    workspaceHref({ businessId: brand.id, tab: next, platform: targetPlatform, scheduleDate: date }) + (target ? '&slot=' + encodeURIComponent(target) : ''),
    { businessId: brand.id, tab, platform });
  // The same page seen differently: the address changes, the history does not grow.
  const show = (next: { tab: WorkspaceTab; platform: PlatformScope }) =>
    workspaceHistory.replace(workspaceHref({ businessId: brand.id, ...next, scheduleDate }), { keepOrigin: true });
  const showScope = (scope: PlatformScope) => show({ tab, platform: scope });
  const cards = { brand, asOf: brand.asOf, scope: platform, onPick: (card: PlatformId) => show(viewFromCard({ tab, platform }, card)) };
  const loop = facts && { facts, readOnly: !paid, view, slotId, scheduleDate, open: openTab, onPick: cards.onPick };
  return (
    <div className={styles.body}>
      <PositionProgress><AccountRail {...cards} loop={paid ? loop : undefined} onAll={() => showScope('all')} /></PositionProgress>
      <div className={styles.center}>
        <AccountHeader view={view} origin={origin} sample={!facts} onOpenTab={openTab} onScope={showScope} />
        <main key={JSON.stringify([tab, platform, slotId, scheduleDate])} className={styles.pane} data-workspace-pane="">
          {loop && (!paid && tab === 'goals' && !facts?.stage
            ? <PositionStart businessId={brand.id} /> : <LoopPage {...loop} />)}
          {!loop && (tab === 'goals' ? <GoalsPage {...cards} live={false} /> : <PageBody view={view} />)}
        </main>
        <BottomTabs view={view} onOpenTab={openTab} />
      </div>
    </div>
  );
}

/**
 * WORKSPACE-V3 (unfinished): the new workspace's frame around an account's five pages. What it shows follows the address
 * (workspace-url.ts, workspace-history.ts).
 */
export function WorkspaceShell({ summary }: { summary: WorkspaceSummary }) {
  const { search, from, sheet } = useWorkspaceHistory();
  const view = viewFromSearch(search, summary.brands);
  const params = new URLSearchParams(search);
  const libraryHref = libraryHrefForView(view, params.get('slot'));
  const chatHref = view ? workspaceHref({ businessId: view.brand.id, tab: view.tab, platform: view.platform,
    scheduleDate: params.get('date') }) : WORKSPACE_PATH;
  const Account = summary.source === 'live' ? LiveAccount : AccountArea;
  return (
    <PositionEdits><div className={`${light.light} ${styles.frame}`} data-workspace-v3="">
      <TopBar chatHref={chatHref} libraryHref={libraryHref} />
      {view
        ? <Account key={view.brand.id} view={view} origin={from} />
        : <div className={styles.body}><PositionProgress />
          <div className={styles.center}><main className={styles.pane}><h1>还没有账号</h1><PositionStart /></main></div>
        </div>}
      <GlobalMenu chatHref={chatHref} libraryHref={libraryHref} open={sheet === 'menu'} />
      {view && <AccountSheets sheet={sheet} brands={summary.brands} brand={view.brand} onBrand={id => workspaceHistory.openFromSheet(
        workspaceHref({ businessId: id, tab: view.tab, platform: 'all' }), { businessId: view.brand.id, tab: view.tab, platform: view.platform })} />}
    </div></PositionEdits>
  );
}
