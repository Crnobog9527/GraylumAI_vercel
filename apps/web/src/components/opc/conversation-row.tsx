'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { CSSProperties } from 'react';
import Link from 'next/link';
import { Ellipsis } from 'lucide-react';
import type { useConversationRename } from '@/hooks/use-conversation-rename';
import styles from './workspace-frame.module.css';

import { chatHref, type ChatRow } from './chat-history';

/** One ordinary conversation in the sidebar: link or inline rename, and its "⋯" menu (rename, delete). */
export function ConversationRow({ conversation, readOnly, menuOpen, menuPosition, onOpenMenu, onCloseMenu, onDelete, rename, active, onFlag }: {
  conversation: ChatRow;
  active?: boolean;
  readOnly?: boolean;
  onFlag: (flag:'archived'|'pinned')=>void;
  menuOpen: boolean;
  menuPosition: CSSProperties;
  onOpenMenu: (event: { currentTarget: HTMLElement }) => void;
  onCloseMenu: () => void;
  onDelete: () => void;
  rename: ReturnType<typeof useConversationRename>;
}) {
  const editing = !readOnly && rename.editingId === conversation.sessionId;
  const title = rename.titleOf(conversation.sessionId, conversation.title);
  return <div className={styles.threadRow} data-active-draft={active || undefined}>
    {editing ? <div className={styles.renameThread}>
      <input className={styles.inlineRename} autoFocus aria-label="重命名对话" maxLength={80} value={rename.value}
        onChange={(event) => rename.setValue(event.target.value)}
        onBlur={() => void rename.save(conversation.sessionId, title)}
        onKeyDown={(event) => {
          // Enter or Esc that accepts or cancels an IME candidate (Chinese input) is not a save or cancel.
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Escape') { event.stopPropagation(); rename.cancel(); }
          if (event.key === 'Enter') event.currentTarget.blur();
        }}/>
    </div> : <Link prefetch={false} className={styles.thread} href={chatHref(conversation)} aria-current={active?'page':undefined}>
      <span>{title}</span>
      <small>{new Date(conversation.lastActivityAt).toLocaleDateString('zh-CN')}
        {readOnly?' · 档案已归档，只读':conversation.pinned?' · 已置顶':conversation.draftId&&!conversation.accountId?' · 历史对话':' · 对话'}</small>
    </Link>}
    {!editing && !readOnly && <button type="button" className={styles.more} aria-label={title + '的更多操作'}
      aria-expanded={menuOpen} onClick={onOpenMenu}><Ellipsis size={17}/></button>}
    {menuOpen && !readOnly && <div className={styles.workMenu} style={menuPosition} role="menu">
      <button role="menuitem" onClick={() => { onCloseMenu(); rename.start(conversation.sessionId, title); }}>
        重命名</button>
      <button role="menuitem" onClick={()=>{onCloseMenu();onFlag('pinned');}}>{conversation.pinned?'取消置顶':'置顶'}</button>
      <button role="menuitem" onClick={()=>{onCloseMenu();onFlag('archived');}}>{conversation.archived?'恢复':'归档'}</button>
      <button role="menuitem" className={styles.danger} onClick={() => { onCloseMenu(); onDelete(); }}>删除对话</button>
    </div>}
  </div>;
}
