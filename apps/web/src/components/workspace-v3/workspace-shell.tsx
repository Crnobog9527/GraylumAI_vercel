'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createContext, useContext, useEffect, useMemo, useRef } from 'react';
import { independentRows } from './writing/directory-model';
import { withWorkNames } from './writing/model';
import Link from 'next/link';
import { Wallet } from 'lucide-react';
import { WorkspaceFeedback } from './workspace-feedback';
import light from '@/components/design/light-tokens.module.css';
import { LanguageSwitch } from '@/components/layout/LanguageSwitch';
import { GlobalHeader } from '@/components/opc/rail-view';
import { AccountAvatar } from '@/components/profile/AccountAvatar';
import { useCreditsBalance } from '@/hooks/use-credits';
import { accountDisplayName } from '@/lib/account-presentation';
import { trpc } from '@/trpc/client';
import { statusOf } from '@/trpc/read-retry';
import { AccountReads, useAccountReads, useDelayedRefresh, useNavigationRefresh } from './account-reads';
import { DirectoryReads, useWorkLibrary, WorkLibrary } from './directory-reads';
import { AccountHeader } from './account-header';
import { PositionProgress } from './position-progress';
import { AccountRail } from './account-rail';
import { AccountSheets } from './account-sheets';
import { BottomTabs } from './bottom-tabs';
import { libraryHrefForView } from './library-route';
import { GlobalMenu } from './global-menu';
import { GoalsPage } from './goals-page';
import { PositionEdits } from './position-start/edits';
import { EmptyPositionStart, PositionStart } from './position-start';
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

function useAccountLinks() {
  const profile = trpc.user.getUserProfile.useQuery(undefined, { refetchOnMount: 'always' });
  const credits = useCreditsBalance();
  return { profile: profile.isFetchedAfterMount && !profile.isError ? profile : { data: undefined }, credits };
}

const AccountLinks = createContext<ReturnType<typeof useAccountLinks> | null>(null);

function ProfileLinks({ rail = false }: { rail?: boolean }) {
  const { profile, credits } = useContext(AccountLinks)!;
  const name = accountDisplayName(profile) ?? '我的账户';
  const level = profile.data?.membership_level;
  const tier = level === 'pro' ? 'Pro' : level === 'gold' ? 'Gold' : level === 'free' ? '免费版' : null;
  const amount = credits.status === 'ready' ? credits.credits : '—';
  return <div className={rail ? styles.railFoot : styles.mobileProfile}>
    <Link prefetch={false} href="/app/profile" aria-label="个人中心" className={styles.profile}>
      <span className={styles.avatar}>
        <AccountAvatar url={profile.data?.avatar_url} initial={Array.from(name)[0]} className={styles.avatarImage} />
      </span>
      {rail && <><span className={styles.nickname}>{name}</span>{tier && <small>{tier}</small>}</>}
    </Link>
    <Link prefetch={false} href="/app/profile?tab=subscription" title="剩余积分" className={styles.credits}>
      {rail && <Wallet size={15} aria-hidden="true" />}
      {credits.reservedReportCredits ? <span className="text-xs leading-tight">
        可用 {amount}<br />报告专用 {credits.reservedReportCredits.toLocaleString('en-US')}
      </span> : <>{amount}<span className={rail ? 'sr-only' : undefined}> 积分</span></>}
    </Link>
    {rail && <WorkspaceFeedback />}
  </div>;
}

function TopBar({ libraryHref, chatHref }: { libraryHref: string; chatHref: string }) {
  return (
    <GlobalHeader chatHref={chatHref} libraryHref={libraryHref} area="chat" onOpenNav={() => workspaceHistory.openSheet('menu')} end={(
      <div className={styles.topEnd}><LanguageSwitch /><ProfileLinks /></div>
    )} />
  );
}

function Sidebar({ children }: { children?: React.ReactNode }) {
  return <div className={styles.sidebar}>
    <PositionProgress>{children}</PositionProgress>
    <ProfileLinks rail />
  </div>;
}

function usePlan(businessId: string, editing: boolean, localPlan: boolean) {
  const query = trpc.growth.summary.useQuery({ businessId }, {
    refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false,
  });
  const hasWorks = query.isFetchedAfterMount && query.data?.businessId === businessId
    && (query.data.slots.some(slot => !!slot.workItemId) || !!query.data.independentWorks?.length);
  const library = useWorkLibrary(!!hasWorks || localPlan, editing);
  const delayed = useDelayedRefresh(library);
  const verified = library.isFetchedAfterMount && (!library.isError || delayed);
  const failed = hasWorks && !verified && library.isError;
  const names = !hasWorks ? undefined : verified && library.data ? library.data
    : failed ? '作品名暂不可用' : '正在读取作品名…';
  const facts = useMemo(() => query.data && withWorkNames(query.data, names), [query.data, names]);
  return { query, facts, library, retryNames: failed ? () => void library.refetch() : undefined };
}

function LiveAccount({ view, origin }: { view: WorkspaceView; origin: unknown }) {
  const businessId = view.brand.id;
  const { search } = useWorkspaceHistory();
  const editing = view.tab === 'works' && !!new URLSearchParams(search).get('slot');
  const reads = useAccountReads();
  const { membership, profile, brands, grant, memberDelayed } = reads;
  const localPlan = grant.isFetchedAfterMount && !grant.isError && grant.data?.localSimulation
    && membership.isFetchedAfterMount && !membership.isError && ['pro', 'gold'].includes(membership.data?.level ?? '')
    && brands.isFetchedAfterMount && !brands.isError && brands.data?.some(b => b.businessId === businessId && !b.isArchived && b.currentSourceVersionId);
  const { query, facts, library, retryNames } = usePlan(businessId, editing, !!localPlan);
  const planDelayed = useDelayedRefresh(query);
  const visit = view.tab + ':' + view.platform;
  useNavigationRefresh(visit, [membership, profile, brands, grant, query, library]);
  if (membership.isError) return <main className={styles.pane}><p role="alert">
    {statusOf(membership.error) === 403 || membership.error?.data?.code === 'FORBIDDEN'
      ? '当前账号没有访问权限。' : '暂时无法核对会员资格。'}
    <button onClick={() => void membership.refetch()}>重试</button></p></main>;
  if (!membership.isFetchedAfterMount) return <main className={styles.pane} role="status">正在核对会员资格…</main>;
  if ((query.isError && !planDelayed) || (query.data && query.data.businessId !== businessId)) {
    return <main className={styles.pane}><p role="alert">暂时读不到当前账号的计划。
      <button type="button" onClick={() => void query.refetch()}>重试</button></p></main>;
  }
  if (!query.isFetchedAfterMount || !facts) return <main className={styles.pane} role="status">正在读取目标和计划…</main>;
  const paid = ['pro', 'gold'].includes(membership.data?.level ?? '');
  const notice = <>
    {memberDelayed && <p role="alert">会员资格暂时未能更新。<button onClick={() => void membership.refetch()}>重试</button></p>}
    {planDelayed && <p role="alert">计划暂时未能更新，显示上次读取的内容。<button onClick={() => void query.refetch()}>重试</button></p>}
  </>;
  return <AccountReads.Provider value={reads}>
    <WorkLibrary.Provider value={library}>
      <DirectoryReads facts={facts} view={view} visit={visit}>
        <AccountArea view={view} origin={origin} paid={paid} facts={facts} retryNames={retryNames} notice={notice} />
      </DirectoryReads>
    </WorkLibrary.Provider>
  </AccountReads.Provider>;
}

function LoopPage(props: LoopPageProps) {
  switch (props.view.tab) {
    case 'goals': return props.readOnly && !props.facts.stage
      ? <PositionStart businessId={props.view.brand.id} /> : <GoalCanvas {...props} />;
    case 'topics':
    case 'works': return <WritingCanvas {...props} />;
    case 'schedule':
    case 'review': return <DeliveryCanvas {...props} />;
  }
}

/** One account's pages. Mounted anew for another brand, so nothing of the brand before it stays on the screen. */
function AccountArea({ view, origin, facts, paid, retryNames, notice }: {
  notice?: React.ReactNode;
  view: WorkspaceView; origin: unknown; facts?: GrowthSummary; paid?: boolean; retryNames?: () => void;
}) {
  const { search } = useWorkspaceHistory();
  const { brand, tab, platform } = view;
  const params = new URLSearchParams(search);
  const selected = params.get('slot');
  const scheduleDate = tab === 'schedule' ? calendarDate(params.get('date')) : null;
  const direct = tab === 'works' && facts && selected?.startsWith('work-')
    ? independentRows(facts, platform).find(row => row.id === selected) : undefined;
  const slot = direct ?? facts?.slots.find(slot => slot.id === selected && (slot.state === 'open' || slot.state === 'taken')
    && (platform === 'all' || slot.platforms.includes(platform)));
  // A stale review link still needs a way back to this platform's list.
  const slotId = tab === 'review' ? selected || null : slot?.id ?? null;
  const reviewTrigger = useRef<string | null>(null);
  useEffect(() => {
    if (tab !== 'review' || slotId || !reviewTrigger.current) return;
    const trigger = document.querySelector<HTMLButtonElement>(reviewTrigger.current);
    reviewTrigger.current = null;
    trigger?.focus();
  }, [tab, platform, slotId]);
  const openTab = (next: WorkspaceTab, target?: string | null, targetPlatform: PlatformScope = platform, date?: string | null) => {
    if (next === 'review' && target) {
      const button = document.activeElement;
      const kind = button?.hasAttribute('data-review-practice') ? '[data-review-practice]'
        : button?.hasAttribute('data-review-actual') ? '[data-review-actual]' : ':not([data-review-practice],[data-review-actual])';
      reviewTrigger.current = '[data-review-slot="' + CSS.escape(target) + '"]' + kind;
    } else reviewTrigger.current = null;
    const href = workspaceHref({ businessId: brand.id, tab: next, platform: targetPlatform, scheduleDate: date });
    workspaceHistory.open(href + (target ? '&slot=' + encodeURIComponent(target) : ''), {
      businessId: brand.id, tab, platform, ...(tab === 'works' && slot?.workItemId ? { fromWork: true } : {}),
    });
  };
  // The same page seen differently: the address changes, the history does not grow.
  const show = (next: { tab: WorkspaceTab; platform: PlatformScope }) =>
    workspaceHistory.replace(workspaceHref({ businessId: brand.id, ...next, scheduleDate }), { keepOrigin: true });
  const showScope = (scope: PlatformScope) => show({ tab, platform: scope });
  const cards = { brand, asOf: brand.asOf, scope: platform, onPick: (card: PlatformId) => show(viewFromCard({ tab, platform }, card)) };
  const loop = facts && { facts, readOnly: !paid, view, slotId, scheduleDate, open: openTab, onPick: cards.onPick,
    closeReview: () => show({ tab: 'review', platform }), reviewLibraryHref: libraryHrefForView(view, selected), retryNames };
  return (
    <div className={styles.body}>
      <Sidebar><AccountRail {...cards} loop={paid ? loop : undefined} onAll={() => showScope('all')} /></Sidebar>
      <div className={styles.center}>
        <AccountHeader view={view} origin={origin} sample={!facts} paid={paid} writing={tab === 'works' && !!slot?.workItemId}
          onOpenTab={openTab} onScope={showScope} />
        <main key={JSON.stringify([tab, platform, slotId, scheduleDate])} className={styles.pane} data-workspace-pane="">
          {retryNames && tab !== 'works' && <p role="alert" className={styles.nameError}>
            作品名暂不可用。<button type="button" onClick={retryNames}>重新读取</button>
          </p>}
          {notice}
          {loop && <LoopPage {...loop} />}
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
  const links = useAccountLinks();
  const { search, from, sheet } = useWorkspaceHistory();
  const view = viewFromSearch(search, summary.brands);
  const params = new URLSearchParams(search);
  const libraryHref = libraryHrefForView(view, params.get('slot'));
  const chatHref = view ? workspaceHref({ businessId: view.brand.id, tab: view.tab, platform: view.platform,
    scheduleDate: params.get('date') }) : WORKSPACE_PATH;
  const Account = summary.source === 'live' ? LiveAccount : AccountArea;
  return (
    <AccountLinks.Provider value={links}><PositionEdits><div className={`${light.light} ${styles.frame}`} data-workspace-v3="">
      <TopBar chatHref={chatHref} libraryHref={libraryHref} />
      {view
        ? <Account key={view.brand.id} view={{ ...view, canSwitch: summary.brands.length > 1 }} origin={from} />
        : <div className={styles.body}><Sidebar />
          <div className={styles.center}><main className={styles.pane}><h1 className="sr-only">还没有账号</h1><EmptyPositionStart /></main></div>
        </div>}
      <GlobalMenu chatHref={chatHref} libraryHref={libraryHref} open={sheet === 'menu'} />
      {view && <AccountSheets sheet={sheet} brands={summary.brands} brand={view.brand} onBrand={id => workspaceHistory.openFromSheet(
        workspaceHref({ businessId: id, tab: view.tab, platform: 'all' }), { businessId: view.brand.id, tab: view.tab, platform: view.platform })} />}
    </div></PositionEdits></AccountLinks.Provider>
  );
}
