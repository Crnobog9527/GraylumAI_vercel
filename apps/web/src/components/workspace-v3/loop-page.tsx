/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { GrowthSummary } from '@repo/api/src/shared/growth';
import type { WorkspaceTab } from './workspace-pages';
import type { WorkspaceView } from './workspace-url';

/** A slot links all three views. Only the server can bind it to a work. */
export type LoopPageProps = {
  view: WorkspaceView;
  facts: GrowthSummary;
  readOnly?: boolean;
  onPick: (card: import('./workspace-types').PlatformId) => void;
  onScope?: (scope: WorkspaceView['platform']) => void;
  slotId: string | null;
  scheduleDate?: string | null;
  publicationId?: string;
  dayView?: 'draft' | 'receipt';
  daySlot?: GrowthSummary['slots'][number];
  closeReview?: () => void;
  reviewLibraryHref?: string;
  retryNames?: () => void;
  open: (tab: WorkspaceTab, slotId?: string | null, platform?: import('./workspace-types').PlatformScope,
    scheduleDate?: string | null, dayView?: 'draft' | 'receipt', publicationId?: string) => void;
};

export const phases = [
  ['第 1 天起', '想清楚做什么号', '说清楚给谁看、和别人哪里不一样'],
  ['第 1 个月', '找到有人看的内容', '试出至少一个有人看的内容方向'],
  ['第 2 个月', '多发有人看的内容', '把有人看的方向做稳，更新不断'],
  ['第 3 个月', '做一个固定栏目', '做出一个固定栏目，让人记得你'],
  ['第 4–6 个月', '每周稳定更新', '不靠硬撑，也能每周按时更新'],
  ['第 7–12 个月', '各个平台单独做好', '各平台都有自己的打法，经验越攒越多'],
] as const;
