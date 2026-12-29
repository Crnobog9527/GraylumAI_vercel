'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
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
import { AccountReads, useAccountReads } from './account-reads';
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
import { DayContext, DayProvider } from './goal-canvas/today';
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

function usePlan(businessId: string) {
  const query = trpc.growth.summary.useQuery({ businessId }, {
    refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false,
  });
  const hasWorks = query.isFetchedAfterMount && query.data?.businessId === businessId
    && query.data.slots.some(slot => !!slot.workItemId);
  const library = trpc.opc.library.useQuery({ search: '', from: null, to: null }, {
    enabled: !!hasWorks, staleTime: 0, refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false,
  });
  // A failed refetch can also mark the query fetched after mount. Trust retained
  // data only after a successful read in this keyed account view.
  const [verified, setVerified] = useState(false);
  if (!verified && hasWorks && library.isFetchedAfterMount && !library.isError && library.data) setVerified(true);
  const failed = hasWorks && !verified && library.isError;
  const names = !hasWorks ? undefined : verified && library.data ? library.data
    : failed ? '作品名暂不可用' : '正在读取作品名…';
  const facts = useMemo(() => query.data && withWorkNames(query.data, names), [query.data, names]);
  return { query, facts, retryNames: failed ? () => void library.refetch() : undefined };
}

function LiveAccount({ view, origin }: { view: WorkspaceView; origin: unknown }) {
  const businessId = view.brand.id;
  const { query, facts, retryNames } = usePlan(businessId);
  const { search } = useWorkspaceHistory();
  // Only the first goals visit can use the reads started alongside the plan.
  // Leaving it permanently retires that visit, even when returning to the same URL.
  const visit = view.tab === 'goals' ? JSON.stringify([view.platform, new URLSearchParams(search).get('slot')]) : null;
  const [initial, setInitial] = useState(visit);
  if (initial && initial !== visit) setInitial(null);
  const preload = !!initial && initial === visit;
  const reads = useAccountReads(preload);
  const { membership } = reads;
  const [verified, setVerified] = useState(false);
  if (!verified && membership.isFetchedAfterMount && !membership.isError && membership.data) setVerified(true);
  const memberError = membership.isError
    ? <p role="alert">暂时无法核对会员资格。<button onClick={() => void membership.refetch()}>重试</button></p> : null;
  if (memberError && !verified) return <main className={styles.pane}>{memberError}</main>;
  if (!membership.isFetchedAfterMount) return <main className={styles.pane} role="status">正在核对会员资格…</main>;
  if (query.isError || (query.data && query.data.businessId !== businessId)) {
    return <main className={styles.pane}><p role="alert">暂时读不到当前账号的计划。
      <button type="button" onClick={() => void query.refetch()}>重试</button></p></main>;
  }
  if (!query.isFetchedAfterMount || !facts) return <main className={styles.pane} role="status">正在读取目标和计划…</main>;
  const paid = !membership.isError && ['pro', 'gold'].includes(membership.data?.level ?? '');
  const area = <AccountArea view={view} origin={origin} paid={paid} facts={facts} retryNames={retryNames} memberError={memberError} />;
  return <AccountReads.Provider value={preload ? reads : null}>
    {facts.dayActorId && (paid || facts.stage) ?
      <DayWorkspace key={[facts.dayActorId, businessId, paid].join('/')} actorId={facts.dayActorId}
        businessId={businessId} readOnly={!paid} refresh={query.dataUpdatedAt}>{area}</DayWorkspace> : area}
  </AccountReads.Provider>;
}

function DayWorkspace({ children, ...props }: {
  children: React.ReactNode; actorId: string; businessId: string; readOnly: boolean; refresh: number;
}) {
  const { growth } = trpc.useUtils().client;
  const { businessId } = props;
  return <DayProvider {...props} api={{
    list: () => growth.today.query({ businessId }),
    apply: command => growth.dayApply.mutate(command),
    receipt: requestId => growth.dayReceipt.query({ businessId, requestId }),
  }}>{children}</DayProvider>;
}

// Only the canvas remounts on navigation. ReportHistory checks its own grant on later visits.
function GoalVisit({ children }: { children: React.ReactNode }) {
  const reads = useAccountReads(true, false);
  const { membership } = reads;
  if (membership.isError) return <p role="alert">暂时无法核对会员资格。<button onClick={() => void membership.refetch()}>重试</button></p>;
  if (!membership.isFetchedAfterMount) return <p role="status">正在核对会员资格…</p>;
  return <AccountReads.Provider value={reads}>{children}</AccountReads.Provider>;
}

function LoopPage(props: LoopPageProps) {
  const initial = useContext(AccountReads);
  switch (props.view.tab) {
    case 'goals': {
      const canvas = props.readOnly && !props.facts.stage
        ? <PositionStart businessId={props.view.brand.id} /> : <GoalCanvas {...props} />;
      return initial ? canvas : <GoalVisit>{canvas}</GoalVisit>;
    }
    case 'topics':
    case 'works': return <WritingCanvas {...props} />;
    case 'schedule':
    case 'review': {
      const { daySlot, facts } = props;
      const detail = props.view.tab === 'review' && daySlot ? { ...facts, slots: [...facts.slots, daySlot] } : facts;
      return <DeliveryCanvas {...props} facts={detail} />;
    }
  }
}

/** One account's pages. Mounted anew for another brand, so nothing of the brand before it stays on the screen. */
function AccountArea({ view, origin, facts, paid, retryNames, memberError }: {
  memberError?: React.ReactNode;
  view: WorkspaceView; origin: unknown; facts?: GrowthSummary; paid?: boolean; retryNames?: () => void;
}) {
  const { search } = useWorkspaceHistory();
  const { brand, tab, platform } = view;
  const params = new URLSearchParams(search);
  const selected = params.get('slot');
  const scheduleDate = tab === 'schedule' ? calendarDate(params.get('date')) : null;
  const tasks = useContext(DayContext);
  const panel = tasks && tab === 'works' && params.get('dayView');
  const dayView: LoopPageProps['dayView'] = panel === 'receipt' || panel === 'draft' ? panel : undefined;
  // An unavailable task link must never resolve to the default (latest) publication.
  const sameBrand = !params.has('business') || params.get('business') === brand.id;
  const publicationId = !params.has('publicationId') ? undefined : tasks && sameBrand ? params.get('publicationId')! : '';
  const detailPage = tab === 'schedule' || tab === 'review';
  const direct = facts && selected?.startsWith('work-') && (tab === 'works' || (tasks && detailPage))
    ? independentRows(facts, platform).find(row => row.id === selected) : undefined;
  const planned = facts?.slots.find(row => row.id === selected && (row.state === 'open' || row.state === 'taken')
    && (platform === 'all' || row.platforms.includes(platform)));
  // A target added after starting a work can be absent from the original plan.
  // Only resolve it from this actor's current task. Never insert it into the calendar or the rail.
  const item = tasks && selected && !direct && !planned && !tasks.stale && (dayView || detailPage) && tasks.data?.tasks.find(t =>
    t.workId && (publicationId === undefined || publicationId === t.publicationId)
    && (t.slotId ?? 'work-' + t.workId) === selected && (platform === 'all' || t.platforms.includes(platform)));
  const fallback = item && selected && facts ? { id: selected, workItemId: item.workId, title: item.label,
    platforms: item.platforms, plannedOn: facts.today, state: 'taken' as const, revision: 1, direction: null } : undefined;
  const slot = direct ?? planned ?? fallback;
  const daySlot = detailPage ? direct ?? fallback : fallback;
  // A stale review link still needs a way back to this platform's list.
  const slotId = tab === 'review' || (tab === 'schedule' && publicationId !== undefined) ? selected || null : slot?.id ?? null;
  const reviewTrigger = useRef<string | null>(null);
  useEffect(() => {
    if (tab !== 'review' || slotId || !reviewTrigger.current) return;
    const trigger = document.querySelector<HTMLButtonElement>(reviewTrigger.current);
    reviewTrigger.current = null;
    trigger?.focus();
  }, [tab, platform, slotId]);
  const openTab: LoopPageProps['open'] = (next, target, targetPlatform = platform, date, panel, publication) => {
    if (next === 'review' && target) {
      const button = document.activeElement;
      const kind = button?.hasAttribute('data-review-practice') ? '[data-review-practice]'
        : button?.hasAttribute('data-review-actual') ? '[data-review-actual]' : ':not([data-review-practice],[data-review-actual])';
      reviewTrigger.current = '[data-review-slot="' + CSS.escape(target) + '"]' + kind;
    } else reviewTrigger.current = null;
    const href = workspaceHref({ businessId: brand.id, tab: next, platform: targetPlatform, scheduleDate: date });
    const detail = (target ? '&slot=' + encodeURIComponent(target) : '') + (panel ? '&dayView=' + panel : '');
    workspaceHistory.open(href + detail + (publication !== undefined ? '&publicationId=' + encodeURIComponent(publication) : ''), {
      businessId: brand.id, tab, platform, ...(tab === 'works' && slot?.workItemId ? { fromWork: true } : {}),
    });
  };
  // The same page seen differently: the address changes, the history does not grow.
  const show = (next: { tab: WorkspaceTab; platform: PlatformScope }) =>
    workspaceHistory.replace(workspaceHref({ businessId: brand.id, ...next, scheduleDate }), { keepOrigin: true });
  const showScope = (scope: PlatformScope) => {
    if (publicationId === undefined || !selected) return show({ tab, platform: scope });
    const next = new URLSearchParams(search);
    next.set('platform', scope);
    workspaceHistory.replace(WORKSPACE_PATH + '?' + next, { keepOrigin: true });
  };
  const cards = { brand, asOf: brand.asOf, scope: platform, onPick: (card: PlatformId) =>
    showScope(viewFromCard({ tab, platform }, card).platform) };
  const loop = facts && { facts, readOnly: !paid, view, slotId, scheduleDate, dayView, daySlot, publicationId,
    open: openTab, onPick: cards.onPick, onScope: showScope,
    closeReview: () => show({ tab: 'review', platform }), reviewLibraryHref: libraryHrefForView(view, selected), retryNames };
  return (
    <div className={styles.body}>
      <Sidebar><AccountRail {...cards} loop={paid ? loop : undefined} onAll={() => showScope('all')} /></Sidebar>
      <div className={styles.center}>
        <AccountHeader view={view} origin={origin} sample={!facts} paid={paid} writing={tab === 'works' && !!slot?.workItemId}
          onOpenTab={openTab} onScope={showScope} />
        <main key={JSON.stringify([tab, platform, slotId, scheduleDate, dayView, publicationId])} className={styles.pane} data-workspace-pane="">
          {retryNames && tab !== 'works' && <p role="alert" className={styles.nameError}>
            作品名暂不可用。<button type="button" onClick={retryNames}>重新读取</button>
          </p>}
          {memberError ?? (loop && <LoopPage {...loop} />)}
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
