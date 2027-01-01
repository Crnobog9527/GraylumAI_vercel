/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */

/**
 * WORKSPACE-V3 (unfinished): what the new shell needs to know about a user's accounts. The sample data and, later, the server's
 * answer have this one shape, so the components do not change when the real data comes.
 */
export type PlatformId = 'instagram' | 'tiktok' | 'youtube' | 'x';
/** What the account pages look at: one platform, or all of the brand's platforms. */
export type PlatformScope = 'all' | PlatformId;

/** One work on one platform. Only `published` counts as published: a failed or a scheduled one does not. */
export interface PlatformPublication {
  platform: PlatformId;
  status: 'published' | 'scheduled' | 'failed';
  /** The day in the user's own time zone, YYYY-MM-DD; null while not published. */
  publishedOn: string | null;
  /** Views, or impressions on X (platforms.ts says which). null: the platform gave no number, which is not zero. */
  reach: number | null;
  likes: number | null;
}

/** One work that went out (or was tried) this month. A post the platform has and Graylum knows no work for stands for itself. */
export interface WorkSummary { id: string; publications: PlatformPublication[] }

export interface PlatformAccount {
  platform: PlatformId;
  name: string;
  /** null: the same as the name, or not known. */
  handle: string | null;
  /** null: not known. */
  fans: number | null;
  /** Change since the start of this week; may be negative. null: not known. */
  weekNewFans: number | null;
  /** The day its posts were last read to the end, YYYY-MM-DD. null: never, or not finished: then no posts means "not known", not "none". */
  readOn: string | null;
}

export interface BrandSummary {
  id: string;
  name: string;
  /** The brand's local day the numbers were read, YYYY-MM-DD: "this month" is the calendar month of this day. */
  asOf: string;
  platforms: PlatformAccount[];
  works: WorkSummary[];
}

export interface WorkspaceSummary {
  /** `sample` puts the 示例数据 mark on every page of the shell. */
  source: 'sample' | 'live';
  brands: BrandSummary[];
  goalCoachActor?: string;
}
