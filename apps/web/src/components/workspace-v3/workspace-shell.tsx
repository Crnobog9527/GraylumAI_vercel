'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { lazy, Suspense, useContext, useEffect, useRef, useState } from 'react';
import { independentRows } from './writing/directory-model';
import Link from 'next/link';
import { Wallet } from 'lucide-react';
import { WorkspaceFeedback } from './workspace-feedback';
import light from '@/components/design/light-tokens.module.css';
import { LanguageSwitch } from '@/components/layout/LanguageSwitch';
import { GlobalHeader } from '@/components/opc/rail-view';
import { AccountAvatar } from '@/components/profile/AccountAvatar';
import { accountDisplayName } from '@/lib/account-presentation';
import { trpc } from '@/trpc/client';
import { useGoalReads, useDelayedRefresh } from './account-reads';
import { Plan } from './plan-reads';
import { AccountHeader } from './account-header';
import { PositionProgress } from './position-progress';
import { AccountRail } from './account-rail';
import { AccountSheets } from './account-sheets';
import { BottomTabs } from './bottom-tabs';
import { libraryHrefForView } from './library-route';
import { GlobalMenu } from './global-menu';
import { WritingCanvas } from './writing';
import { GoalsPage } from './goals-page';
import { OpeningGoals } from './position-start/simulation-panel';
import { PositionStart } from './position-start';
import { GoalCanvas } from './goal-canvas';
import { DayContext, DayProvider } from './goal-canvas/today';
import type { LoopPageProps } from './loop-page';
import { PageBody } from './page-body';
import type { DayTask } from '@repo/api/src/shared/growth/dayTasks';
import type { GrowthSummary } from '@repo/api/src/shared/growth';
import type { PlatformId, PlatformScope, WorkspaceSummary } from './workspace-types';
import { useWorkspaceHistory, workspaceHistory } from './workspace-history';
import type { WorkspaceTab } from './workspace-pages';
import { calendarDate, viewFromCard, viewFromSearch, workspaceHref, WORKSPACE_PATH, type WorkspaceView } from './workspace-url';
import styles from './workspace-v3.module.css';

function ProfileLinks({ rail = false }: { rail?: boolean }) {
  const { profile: read, credits } = useGoalReads();
  const profile = read.isFetchedAfterMount && !read.isError ? read : { data: undefined };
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

const GoalCoach = lazy(() => import('./goal-coach').then(m => ({ default: m.GoalCoach })));

function LiveAccount({ view, origin, goalCoachActor }: { view: WorkspaceView; origin: unknown; goalCoachActor?: string }) {
  const businessId = view.brand.id;
  const { membership, memberDelayed, profile, brands } = useGoalReads();
  const { query, facts, retryNames } = useContext(Plan)!;
  const planDelayed = useDelayedRefresh(query);
  const profileDelayed = useDelayedRefresh(profile);
  if ((query.isError && !planDelayed) || (query.data && query.data.businessId !== businessId)) {
    return <main className={styles.pane}><p role="alert">暂时读不到当前账号的计划。
      <button type="button" onClick={() => void query.refetch()}>重试</button></p></main>;
  }
  if (!facts) {
    return <main className={styles.pane}><p role="status">正在读取目标和计划…</p></main>;
  }
  const paid = ['pro', 'gold'].includes(membership.data?.level ?? '');
  if (!query.isFetchedAfterMount) {
    return <AccountArea key="snapshot" view={view} origin={origin} facts={facts} preview />;
  }
  const notice = <>
    {memberDelayed && <p role="alert">会员资格暂时未能更新。<button onClick={() => void membership.refetch()}>重试</button></p>}
    {planDelayed && <p role="alert">计划暂时未能更新，显示上次读取的内容。<button onClick={() => void query.refetch()}>重试</button></p>}
  </>;
  const coach = goalCoachActor && view.tab === 'goals' &&
    profile.isFetchedAfterMount && (!profile.isError || profileDelayed) && profile.data?.id === goalCoachActor &&
    brands.isFetchedAfterMount && !brands.isError && brands.data?.some(b => b.businessId === businessId && !b.isArchived && b.currentSourceVersionId)
    ? <Suspense fallback={null}><GoalCoach key={goalCoachActor + businessId} businessId={businessId} platform={view.platform} /></Suspense> : null;
  const area = <AccountArea coach={coach} view={view} origin={origin} paid={paid} facts={facts} retryNames={retryNames} notice={notice} />;
  return facts.dayActorId && (paid || facts.stage) ?
    <DayWorkspace key={[facts.dayActorId, businessId, paid].join('/')} actorId={facts.dayActorId}
      businessId={businessId} readOnly={!paid} refresh={query.dataUpdatedAt}>{area}</DayWorkspace> : area;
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

const DeliveryCanvas = lazy(() => import('./delivery').then(m => ({ default: m.DeliveryCanvas })));

function LoopPage(props: LoopPageProps) {
  switch (props.view.tab) {
    case 'goals': return <OpeningGoals>{props.readOnly && !props.facts.stage
      ? <PositionStart businessId={props.view.brand.id} /> : <GoalCanvas {...props} />}</OpeningGoals>;
    case 'topics':
    case 'works': return <Suspense fallback={<p role="status">正在读取作品…</p>}>
      <WritingCanvas {...props} />
    </Suspense>;
    case 'schedule':
    case 'review': {
      const { daySlot, facts } = props;
      const detail = props.view.tab === 'review' && daySlot ? { ...facts, slots: [...facts.slots, daySlot] } : facts;
      return <Suspense fallback={<p role="status">正在读取…</p>}><DeliveryCanvas {...props} facts={detail} /></Suspense>;
    }
  }
}

/** One account's pages. Mounted anew for another brand, so nothing of the brand before it stays on the screen. */
function AccountArea({ view, origin, facts, paid, retryNames, notice, preview, coach }: {
  coach?: React.ReactNode;
  preview?: boolean;
  notice?: React.ReactNode;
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
  const matches = (t: DayTask) => t.workId && (publicationId === undefined || publicationId === t.publicationId)
    && (t.slotId ?? 'work-' + t.workId) === selected && (platform === 'all' || t.platforms.includes(platform));
  const current = tasks && selected && !direct && !planned && !tasks.stale && (dayView || detailPage)
    && tasks.data?.tasks.find(matches);
  // The day provider is keyed by actor, brand and access. Keep only the open draft's link
  // across a temporary failure, never the list or a shortcut for a later visit.
  const [draft, setDraft] = useState<{ search: string; task: DayTask }>();
  const editing = dayView === 'draft' && sameBrand && !direct && !planned;
  const interrupted = tasks?.interrupted;
  const retain = editing && interrupted && draft?.search === search && (!interrupted.snapshot
    || interrupted.snapshot.tasks.some(t => matches(t) && t.workId === draft.task.workId));
  const item = current || (retain ? draft.task : undefined);
  if (editing && item) {
    if (draft?.search !== search || draft.task !== item) setDraft({ search, task: item });
  } else if (draft) setDraft(undefined);
  const fallback = item && selected && facts ? { id: selected, workItemId: item.workId, title: item.label,
    legacy: item.workId && facts.legacyWorks?.includes(item.workId) ? true as const : undefined,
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
        <main key={JSON.stringify([tab, platform, slotId, scheduleDate, dayView, publicationId])} className={styles.pane}
          data-workspace-pane="" inert={preview} aria-busy={preview}>
          {retryNames && tab !== 'works' && <p role="alert" className={styles.nameError}>
            作品名暂不可用。<button type="button" onClick={retryNames}>重新读取</button>
          </p>}
          {notice}
          {loop && <LoopPage {...loop} />}
          {!loop && (tab === 'goals' ? <GoalsPage {...cards} live={false} /> : <PageBody view={view} />)}
        </main>
        {coach}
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
  const libraryHref = libraryHrefForView(view, params.get('slot'), params);
  const chatHref = view ? workspaceHref({ businessId: view.brand.id, tab: view.tab, platform: view.platform,
    scheduleDate: params.get('date') }) : WORKSPACE_PATH;
  const Account = summary.source === 'live' ? LiveAccount : AccountArea;
  return (
    <div className={`${light.light} ${styles.frame}`} data-workspace-v3="">
      <TopBar chatHref={chatHref} libraryHref={libraryHref} />
      {view
        ? <Account goalCoachActor={summary.goalCoachActor} key={view.brand.id} view={{ ...view, canSwitch: summary.brands.length > 1 }} origin={from} />
        : <div className={styles.body}><Sidebar />
          <div className={styles.center}><main className={styles.pane}><h1 className="sr-only">还没有账号</h1>
            <OpeningGoals><PositionStart /></OpeningGoals></main></div>
        </div>}
      <GlobalMenu chatHref={chatHref} libraryHref={libraryHref} open={sheet === 'menu'} />
      {view && <AccountSheets sheet={sheet} brands={summary.brands} brand={view.brand} onBrand={id => workspaceHistory.openFromSheet(
        workspaceHref({ businessId: id, tab: view.tab, platform: 'all' }), { businessId: view.brand.id, tab: view.tab, platform: view.platform })} />}
    </div>
  );
}
