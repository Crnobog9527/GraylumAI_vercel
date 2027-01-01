/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { CSSProperties, KeyboardEvent, ReactNode, Ref, SyntheticEvent } from 'react';
import Link from 'next/link';
import { ArrowRight, ChevronDown, Ellipsis, Grid2X2, Pencil, Pin, Sparkles, Trash2, X } from 'lucide-react';
import { ANNOUNCEMENT } from '@/lib/announcement';
import { useAvatarVideoNav } from './use-avatar-video-nav';
import { HoverPrefetchLink } from './hover-prefetch-link';
import styles from './workspace-frame.module.css';
import { AccountAvatar } from '../profile/AccountAvatar';

/**
 * Display-only parts of the workspace shell: the top bar, the announcement, and the left rail with its
 * function links, the platform / account / work list and the bottom widgets. They take data and callbacks
 * only (no queries, no sign-in); `WorkspaceFrame` owns the data, the open menus and the dialogs. The landing
 * page renders the same markup from the fixtures in `components/chat-display/fixtures/rail.ts`.
 */

/**
 * Which page the shell is around. `tools` is the phone's 功能 page and `history` its 对话 page (the rail's own list, shown as
 * the page): both exist for a phone's bottom bar (phone-tabs.tsx) and look like any other area on a computer.
 */
export type RailArea = 'chat' | 'library' | 'avatar-video' | 'topics' | 'marketplace' | 'search' | 'start' | 'review' | 'schedule' | 'tools' | 'history'
  | 'integrations' | 'home' | 'profile';
type Click = (event: SyntheticEvent<HTMLElement>) => void;

/**
 * Top bar: logo, the main pages, and the phone menu button. `end` sits on the right of the bar (the language switch).
 * Owner 2026-12-20 (g-graylum#1205/#1208): the pages that are not one conversation moved here from the rail — 资料库, 发布排期,
 * 数据复盘 (both while the data review is switched on, `dataReview`) and 功能广场; 集成 is reached from 个人中心. A phone's bar keeps
 * 首页, 对话 and 个人中心, plus 资料库 and 数字分身 together where the studio is available.
 */
export function GlobalHeader({ area, onOpenNav, end, dataReview = false, libraryHref = '/app/library', chatHref = '/app/positioning' }: {
  area: RailArea; onOpenNav?: () => void; end?: ReactNode; libraryHref?: string;
  chatHref?: string; dataReview?: boolean }) {
  const studio = useAvatarVideoNav();
  const at = (...areas: RailArea[]) => areas.includes(area) ? 'page' as const : undefined;
  return <header className={styles.global}>
    <Link prefetch={false} href="/app" className={styles.brand}><img src="/graylum-logo.png" alt="" />Graylum</Link>
    <button type="button" className={styles.mobileGlobalMenu} aria-label="打开导航" onClick={onOpenNav}><Grid2X2 size={17}/></button>
    <nav aria-label="全局导航" className={studio ? styles.studioNav : undefined}><Link prefetch={false} href="/app" aria-current={at('home')}>首页</Link>
      <Link prefetch={false} href={chatHref} aria-current={at('chat', 'topics', 'start', 'search', 'history')}>对话</Link>
      <Link prefetch={area !== 'library'} href={libraryHref} className={studio ? undefined : styles.wideOnly} aria-current={at('library')}>
        资料库</Link>
      {studio && <a href="/app/avatar-video" aria-current={at('avatar-video')}>数字分身</a>}
      {dataReview && <Link prefetch={false} href="/app/publish-schedule" className={styles.wideOnly} aria-current={at('schedule')}>
        发布排期</Link>}
      {dataReview && <Link prefetch={area !== 'review'} href="/app/publish-monitor" className={styles.wideOnly} aria-current={at('review')}>
        数据复盘</Link>}
      <Link prefetch={false} href="/app/workbench/marketplace" className={styles.wideOnly} aria-current={at('marketplace')}>
        功能广场</Link>
      <Link prefetch={false} href="/app/profile" aria-current={at('profile', 'integrations')}>个人中心</Link></nav>
    {end&&<div className={styles.globalEnd}>{end}</div>}
  </header>;
}

/**
 * The line under the top bar (Owner 2026-11-12: "现在这个一片灰再加一点字，就是太单调了……视觉风格跟动效，还是要和我们落地页
 * 现在上面的设计风格一致"): the announcement's words and its button on the landing page's morning light, which drifts slowly
 * where motion is welcome. What it says is `message` (lib/announcement.ts; a promotion goes there). `notice` is an
 * environment note shown before it. Closing is the caller's (useAnnouncementOpen remembers it).
 */
export function AnnouncementBar({ notice, returnParam = '', onClose, message = ANNOUNCEMENT }: {
  notice?: string; returnParam?: string; onClose?: () => void; message?: { id: string; text: string; cta: string; href: string };
}) {
  return <div className={styles.announcement} data-announcement={message.id}>{notice&&<span>{notice}</span>}
    <i className={styles.announcementMark} aria-hidden="true"><Sparkles size={13}/></i><strong>{message.text}</strong>
    <Link prefetch={false} href={message.href+returnParam}>{message.cta}<ArrowRight size={13} aria-hidden="true"/></Link>
    <button type="button" aria-label="关闭公告" onClick={onClose}><X size={15}/></button></div>;
}

/**
 * The left rail: new conversation, 搜索, then `children` (RailHistory, RailNotices, RailBottom). `returnParam` is the
 * "?returnTo=…" the search page uses to come back. Owner 2026-12-20 (g-graylum#1205/#1208): the other function links moved to
 * the top bar (GlobalHeader), 多模型对比 and 评审团 to the message box's "+" menu; the rail keeps the conversations.
 */
export function RailView({ area, returnParam = '', onCloseMobile, children }: {
  area: RailArea; returnParam?: string; onCloseMobile?: () => void; children: ReactNode;
}) {
  return <aside className={styles.rail} aria-label="工作区导航">
    <div className={styles.railMobile}><button aria-label="关闭导航" onClick={onCloseMobile}>关闭工作列表</button></div>
    {/* The phone's 对话 page: the rail is the page, under its name (workspace-frame.module.css shows it on a phone only). */}
    {area==='history'&&<h1 className={styles.phoneTitle}>对话</h1>}
    <HoverPrefetchLink className={styles.newConversation} href="/app/positioning">
      <img className={styles.newConversationIcon} src="/opc-reference/new-chat.svg" alt=""/>新对话</HoverPrefetchLink>
    <nav className={styles.railNav} aria-label="工作区功能">
      <HoverPrefetchLink href={'/app/workbench/search'+returnParam} aria-current={area==='search'?'page':undefined}>
        <img className={styles.navIcon} src="/opc-reference/magnifying-glass.svg" alt=""/>搜索</HoverPrefetchLink>
    </nav>
    {children}
  </aside>;
}

/** The scrolling list of platforms, accounts and work. `onControl` fires when the user takes over the scroll. */
export function RailHistory({ historyRef, archiveView, onToggleArchive, onControl, onScroll, children }: {
  historyRef?: Ref<HTMLDivElement>; archiveView: boolean; onToggleArchive?: () => void; onControl?: () => void;
  onScroll?: () => void; children: ReactNode;
}) {
  return <div ref={historyRef} className={styles.history} aria-label="平台、账号与工作" onPointerDownCapture={onControl} onWheelCapture={onControl}
    onTouchStartCapture={onControl} onKeyDownCapture={onControl} onScroll={onScroll}>
    <div className={styles.historyHead}><span>{archiveView?'归档记录':'平台 · 账号 · 工作'}</span>
      <button onClick={onToggleArchive}>{archiveView?'返回最近工作':'查看归档'}</button></div>
    {children}
  </div>;
}

/**
 * A <details> reports every change of its open state, the page's own included, and the report comes later, as a task. A report
 * that only repeats the state the page set is dropped: arriving after a newer change (the rail opening the group of the
 * positioning on screen right after restoring it folded, review of #2101) it would fold the group again.
 */
function userToggle(next: boolean, shown: boolean, onToggle?: (open: boolean) => void) {
  if (next !== shown) onToggle?.(next);
}

/** A collapsible group: a platform, "对话" or "待归类". */
export function RailGroup({ title, open, onToggle, children }: {
  title: string; open: boolean; onToggle?: (open: boolean) => void; children: ReactNode;
}) {
  return <details open={open} onToggle={event=>userToggle(event.currentTarget.open,open,onToggle)}>
    <summary>{title}<ChevronDown size={14}/></summary>{children}</details>;
}

/** An account inside a platform, with its inline rename. */
export function RailAccount({ name, open, onToggle, renaming, renameValue, onRenameValue, onStartRename, onSaveRename, onCancelRename, children }: {
  name: string; open: boolean; onToggle?: (open: boolean) => void; renaming: boolean; renameValue: string;
  onRenameValue?: (value: string) => void; onStartRename?: () => void; onSaveRename?: () => void; onCancelRename?: () => void;
  children: ReactNode;
}) {
  const key = (event: KeyboardEvent) => {
    event.stopPropagation();
    if (event.key === 'Escape') onCancelRename?.();
    if (event.key === 'Enter') onSaveRename?.();
  };
  const press = (event: SyntheticEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (renaming) onSaveRename?.(); else onStartRename?.();
  };
  return <details open={open} onToggle={event=>userToggle(event.currentTarget.open,open,onToggle)} className={styles.account}>
    <summary>{renaming
      ?<input className={styles.accountRename} aria-label="重命名账号" maxLength={120} autoFocus value={renameValue}
        onClick={event=>event.stopPropagation()} onChange={event=>onRenameValue?.(event.target.value)} onKeyDown={key}/>
      :<span>{name}</span>}
      <button type="button" aria-label={renaming?'保存账号名称':'重命名账号 '+name} onClick={press}>{renaming?'✓':<Pencil size={14}/>}</button>
      <ChevronDown size={13}/></summary>
    {children}
  </details>;
}

/**
 * The "定位策略" row of an account. `confirmed` rows open the strategy overview (`statusLabel` is "当前 v2" or "已确认");
 * the others link to the unfinished positioning draft ("进行中").
 */
export function RailStrategyRow({ draftId, accountName, confirmed, statusLabel, reviewNote = '', onOpen, menuOpen, menuPosition, onOpenMenu, onView,
  opening = false, discussionNotice, onBackToDiscussion, active = false, onDelete }: {
  draftId: string; accountName: string; confirmed: boolean; statusLabel?: string; reviewNote?: string; onOpen?: () => void;
  /** The positioning on screen (rail-active-draft.ts). */ active?: boolean;
  menuOpen: boolean; menuPosition: CSSProperties; onOpenMenu?: Click; onView?: () => void;
  opening?: boolean; discussionNotice?: string; onBackToDiscussion?: () => void;
  /** A strategy still in progress can be deleted with its conversation (Owner 2026-12-20, g-graylum#1182). */
  onDelete?: () => void;
}) {
  const draftHref = '/app/positioning/' + draftId;
  const current = active ? 'page' as const : undefined;
  return <div className={styles.strategyRow} data-active-draft={active || undefined}>
    {confirmed
      ?<button type="button" className={styles.strategy} aria-current={current} onClick={onOpen}>
        <span><Pin size={12}/>定位策略</span><small>{statusLabel} · {accountName}{reviewNote}</small></button>
      :<Link prefetch={false} className={styles.strategy} aria-current={current} href={draftHref}>
        <span><Pin size={12}/>定位策略</span><small>进行中 · {accountName}{reviewNote}</small></Link>}
    <button type="button" className={styles.strategyMore} aria-label="定位策略的更多操作" aria-expanded={menuOpen} onClick={onOpenMenu}>···</button>
    {menuOpen&&<div className={styles.workMenu} style={menuPosition} role="menu">
      {confirmed&&<button role="menuitem" onClick={onView}>查看或修改定位</button>}
      {confirmed
        ?<button role="menuitem" disabled={opening||!!discussionNotice} onClick={onBackToDiscussion}>{opening?'正在打开…':'回到策略讨论'}</button>
        :<Link prefetch={false} role="menuitem" href={draftHref}>回到策略讨论</Link>}
      {confirmed&&discussionNotice&&<small>{discussionNotice}</small>}
      {!confirmed&&onDelete&&<button role="menuitem" className={styles.danger} onClick={onDelete}>删除对话</button>}
    </div>}</div>;
}

/**
 * A positioning's 第一周选题 conversation, its own row under the account (or under 待归类 next to the positioning): it is not the
 * positioning conversation (Owner 2026-12-20, g-graylum#1182).
 */
export function RailTopicsRow({ draftId, sessionId, onDelete, name = '第一周选题', note, active = false }: {
  draftId: string; sessionId?: string; onDelete?: () => void; name?: string; note: string; active?: boolean;
}) {
  return <div className={styles.threadRow} data-active-draft={active || undefined}>
    <Link prefetch={false} className={styles.thread} aria-current={active ? 'page' : undefined}
      href={'/app/positioning/' + draftId + '/topics' + (sessionId ? '?session=' + sessionId : '')}>
      <span>{name}</span><small>{note}</small></Link>
    {onDelete && <button type="button" className={styles.topicDelete} aria-label={'删除' + name} onClick={onDelete}><Trash2 size={15}/></button>}
  </div>;
}

/** A small grey line in the list, e.g. "定位策略待建立". */
export function RailEmpty({ children }: { children: ReactNode }) {
  return <p className={styles.empty}>{children}</p>;
}

/** "查看更早 N 项" under an account's work. */
export function RailOlder({ count, onClick }: { count: number; onClick?: () => void }) {
  return <button className={styles.older} onClick={onClick}>查看更早 {count} 项</button>;
}

/** One topic's conversation under an account: link or inline rename, and its "⋯" menu. */
export function RailWorkThread({ sessionId, name, pinned = false, dateLabel, active, renaming, renameValue, onRenameValue, onCancelRename, onSaveRename,
  menuOpen, menuPosition, onOpenMenu, archiveView, confirming, onRename, onPin, onArchive, onRestore, onRemove, onDeleteConversation,
  onDeleteArtifact }: {
  sessionId: string; name: string; pinned?: boolean; dateLabel: string; active: boolean; renaming: boolean; renameValue: string;
  onRenameValue?: (value: string) => void; onCancelRename?: () => void; onSaveRename?: () => void;
  menuOpen: boolean; menuPosition: CSSProperties; onOpenMenu?: Click; archiveView: boolean; confirming: boolean;
  onRename?: () => void; onPin?: () => void; onArchive?: () => void; onRestore?: () => void; onRemove?: () => void;
  onDeleteConversation?: () => void; onDeleteArtifact?: () => void;
}) {
  const key = (event: KeyboardEvent) => {
    if (event.key === 'Escape') onCancelRename?.();
    if (event.key === 'Enter' && renameValue.trim()) onSaveRename?.();
  };
  return <div className={styles.threadRow}>
    {renaming
      ?<div className={styles.renameThread}>
        <input className={styles.inlineRename} autoFocus aria-label="重命名对话" maxLength={160} value={renameValue}
          onChange={event=>onRenameValue?.(event.target.value)} onKeyDown={key}/><small>{dateLabel} · 工作对话</small></div>
      :<Link prefetch={false} className={styles.thread} aria-current={active?'page':undefined} href={'/app/runtime?session='+sessionId}>
        <span>{pinned&&<Pin size={12} aria-label="已置顶"/>}{name}</span><small>{dateLabel} · 工作对话</small></Link>}
    <button className={styles.more} aria-label={name+'的更多操作'} aria-expanded={menuOpen} onClick={onOpenMenu}><Ellipsis size={17}/></button>
    {menuOpen&&<div className={styles.workMenu} style={menuPosition} role="menu">
      <button role="menuitem" onClick={onRename}>重命名</button>
      {archiveView
        ?<button role="menuitem" onClick={onRestore}>恢复归档</button>
        :<><button role="menuitem" onClick={onPin}>{pinned?'取消置顶':'置顶'}</button><button role="menuitem" onClick={onArchive}>归档</button></>}
      <button role="menuitem" className={styles.danger} onClick={onRemove}>{confirming?'确认从列表移除（内容不删除）':'从列表移除'}</button>
      <button role="menuitem" className={styles.danger} onClick={onDeleteConversation}>
        永久删除对话记录</button>
      <button role="menuitem" className={styles.danger} onClick={onDeleteArtifact}>
        永久删除稿件与成果</button></div>}
  </div>;
}

/** Error or status lines under the list (rename, delete and discussion results). */
export function RailNotices({ items }: { items: Array<{ text: string; role: 'alert' | 'status' }> }) {
  return <>{items.map((item, index) => <p key={index} role={item.role} className={styles.uiError}>{item.text}</p>)}</>;
}

/** Feedback, credits and the account button at the bottom of the rail. */
export function RailBottom({ creditsLabel, creditsOpen, profileOpen, avatar, avatarUrl, name, membership, onFeedback, onCredits, onProfile }: {
  creditsLabel: React.ReactNode; creditsOpen: boolean; profileOpen: boolean; avatar: string; avatarUrl?: string | null;
  name: string; membership: string;
  onFeedback?: Click; onCredits?: Click; onProfile?: Click;
}) {
  return <div className={styles.railBottom}><div className={styles.creditWidget}>
    <button type="button" onClick={onFeedback}><img className={styles.navIcon} src="/opc-reference/feedback.svg" alt=""/>在线反馈
      <img className={styles.externalIcon} src="/opc-reference/arrow-up-right.svg" alt=""/></button>
    <button type="button" aria-expanded={creditsOpen} onClick={onCredits}>
      <img className={styles.navIcon} src="/opc-reference/wallet-color.svg" alt=""/>积分 <small>{creditsLabel}</small></button></div>
    <button type="button" className={styles.profile} aria-expanded={profileOpen} onClick={onProfile}>
      <AccountAvatar className={styles.avatar} url={avatarUrl} initial={avatar}/>
      <span>{name}<small>{membership}</small></span><ChevronDown size={14}/></button></div>;
}
