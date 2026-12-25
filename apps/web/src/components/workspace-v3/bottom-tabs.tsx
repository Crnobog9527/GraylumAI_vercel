'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { CalendarDays, ChartNoAxesColumn, Flag, LayoutGrid, Lightbulb } from 'lucide-react';
import { WorkspaceLink } from './workspace-link';
import { pageName, WORKSPACE_TABS, type WorkspaceTab } from './workspace-pages';
import { workspaceHref, type WorkspaceView } from './workspace-url';
import styles from './workspace-v3.module.css';

const ICONS = { goals: Flag, topics: Lightbulb, works: LayoutGrid, schedule: CalendarDays, review: ChartNoAxesColumn } satisfies Record<WorkspaceTab, unknown>;

/** A phone's five pages, at the foot of the screen (the header's tabs are hidden there). */
export function BottomTabs({ view, onOpenTab }: { view: WorkspaceView; onOpenTab: (tab: WorkspaceTab) => void }) {
  const { brand, tab, platform } = view;
  const platforms = brand.platforms.map(account => account.platform);
  return (
    <nav aria-label="账号页面" className={styles.bottomTabs}>
      {WORKSPACE_TABS.map(({ id }) => {
        const Icon = ICONS[id];
        return (
          <WorkspaceLink key={id} current={id === tab} href={workspaceHref({ businessId: brand.id, tab: id, platform })} onOpen={() => onOpenTab(id)}>
            <Icon size={21} strokeWidth={id === tab ? 2.2 : 1.8} aria-hidden="true" /><span>{pageName(id, platform, platforms, 'phone')}</span>
          </WorkspaceLink>
        );
      })}
    </nav>
  );
}
