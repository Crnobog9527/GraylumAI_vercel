'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import Link from 'next/link';
import { BookOpen, Home, LayoutGrid, MessageCircle, Undo2, UserRound } from 'lucide-react';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { workspaceHistory } from './workspace-history';
import styles from './workspace-v3.module.css';

/** The old workspace's own first page: where 「回到旧版」 goes. */
export const OLD_WORKSPACE_PATH = '/app/positioning';
const ENTRIES = [
  { href: '/app', name: '首页', Icon: Home },
  { href: '/app/workspace', name: '对话', Icon: MessageCircle },
  { href: '/app/library', name: '资料库', Icon: BookOpen },
  { href: '/app/workbench/marketplace', name: '功能广场', Icon: LayoutGrid },
  { href: '/app/profile', name: '个人中心', Icon: UserRound },
  { href: OLD_WORKSPACE_PATH, name: '回到旧版', Icon: Undo2 },
];

/**
 * A phone's list of the site's pages (a computer has them in the top bar). The links replace the sheet's own history entry, so
 * back from the page they open returns to the workspace with the sheet closed.
 */
export function GlobalMenu({ open, libraryHref, chatHref }: { open: boolean; libraryHref: string; chatHref: string }) {
  return (
    <Sheet open={open} onOpenChange={next => { if (!next) workspaceHistory.closeSheet(); }}>
      <SheetContent tone="light" side="bottom" className={styles.sheet}>
        <SheetTitle className={styles.sheetTitle}>全部入口</SheetTitle>
        <SheetDescription className="sr-only">选择要去的页面</SheetDescription>
        <nav aria-label="全部入口" className={styles.sheetList}>
          {ENTRIES.map(({ href, name, Icon }) => (
            <Link key={name} replace prefetch={false}
              href={href === '/app/library' ? libraryHref : href === '/app/workspace' ? chatHref : href}>
              <Icon size={20} strokeWidth={1.8} aria-hidden="true" />{name}</Link>
          ))}
        </nav>
      </SheetContent>
    </Sheet>
  );
}
