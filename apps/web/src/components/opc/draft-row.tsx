'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { CSSProperties } from 'react';
import Link from 'next/link';
import { Ellipsis } from 'lucide-react';
import styles from './workspace-frame.module.css';
import { shownBusinessName } from './positioning-name';

export type UnassignedDraft = {
  draftId: string; sessionId?: string; projectId?: string; businessName?: string; state?: string;
  conversationDeleted?: boolean; topicSessionId?: string | null; businessId?: string; createdAt?: string;
};

/** The rename box of a row (use-draft-rename.ts). */
export type DraftRename = { editing: boolean; value: string; busy: boolean; onValue: (value: string) => void;
  onStart: () => void; onSave: () => void; onCancel: () => void };

/**
 * A positioning draft under "待归类". Its "⋯" menu deletes the conversation (one click, like any
 * conversation); Owner 2026-12-20 (g-graylum#1182) the row then leaves the rail (workspace-frame.tsx), replacing the read-only
 * row of 2026-10-14. The menu also renames the positioning.
 */
export function DraftRow({ draft, review, active = false, menuOpen, menuPosition, onOpenMenu, onCloseMenu, onDeleteConversation, onDeleteDraft,
  rename, onAttach }: {
  draft: UnassignedDraft;
  /** The newest jury review's mark while it runs or waits for the chapter choices (fusionReview.mine). */
  review?: string | null;
  /** The positioning on screen (rail-active-draft.ts): marked like the open conversation. */
  active?: boolean;
  menuOpen: boolean;
  menuPosition: CSSProperties;
  onOpenMenu: (event: { currentTarget: HTMLElement }) => void;
  onCloseMenu: () => void;
  onDeleteConversation: (sessionId: string, name: string) => void;
  onDeleteDraft: (projectId: string, name: string) => void;
  rename?: DraftRename;
  /** 归到账号, offered for a finalized positioning (TOPIC-MULTI). */
  onAttach?: () => void;
}) {
  const name = shownBusinessName(draft.businessName, draft.createdAt) + ' · 定位分析';
  const status = (draft.conversationDeleted ? '对话已删除 · 只读' : draft.state === 'published' ? '已确认' : '进行中')
    + (review ? ' · ' + review : '');
  const canDelete = draft.conversationDeleted ? Boolean(draft.projectId) : Boolean(draft.sessionId);
  if (rename?.editing) return <form className={styles.threadRow} onSubmit={event => { event.preventDefault(); rename.onSave(); }}>
    <div className={styles.renameThread}><input className={styles.inlineRename} aria-label="定位分析的新名字" autoFocus maxLength={120} value={rename.value}
      disabled={rename.busy} onChange={event => rename.onValue(event.target.value)}
      onKeyDown={event => { if (event.key === 'Escape') rename.onCancel(); }} onBlur={() => { if (!rename.busy) rename.onSave(); }}/>
    <small>定位分析</small></div>
  </form>;
  return <div className={styles.threadRow} data-active-draft={active || undefined}>
    <Link prefetch={false} className={styles.thread} aria-current={active ? 'page' : undefined}
      href={'/app/positioning/' + draft.draftId}><span>{name}</span><small>{status}</small></Link>
    {canDelete && <button type="button" className={styles.more} aria-label={name + '的更多操作'} aria-expanded={menuOpen}
      onClick={onOpenMenu}><Ellipsis size={17}/></button>}
    {menuOpen && <div className={styles.workMenu} style={menuPosition} role="menu">
      {rename && draft.businessId && !draft.conversationDeleted
        && <button role="menuitem" onClick={() => { onCloseMenu(); rename.onStart(); }}>重命名</button>}
      {onAttach && draft.state === 'published' && !draft.conversationDeleted
        && <button role="menuitem" onClick={() => { onCloseMenu(); onAttach(); }}>归到账号</button>}
      {draft.conversationDeleted
        ? <button role="menuitem" className={styles.danger}
          onClick={() => { onCloseMenu(); onDeleteDraft(draft.projectId!, name); }}>永久删除稿件与成果</button>
        : <button role="menuitem" className={styles.danger}
          onClick={() => { onCloseMenu(); onDeleteConversation(draft.sessionId!, name); }}>删除对话</button>}
    </div>}
  </div>;
}
