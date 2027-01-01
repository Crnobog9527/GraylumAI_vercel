/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// The benchmark table (RESEARCH_TOOLS_PLAN.md §1.4): one row per account, numbers computed by code from fetched
// evidence (RT-4a `accountMetrics`), each with the evidence refs it came from. A missing number stays missing and
// is shown as such, never as 0.
import type { BenchmarkCategory } from "../../../../../packages/api/src/services/research/benchmark/classify";
import type { AccountMetrics } from "../../../../../packages/api/src/services/research/benchmark/metrics";
import type { SocialPlatform } from "../../../../../packages/api/src/services/research/vendors/types";
import { MISSING_TEXT, platformLabel } from "./research-model";

export interface BenchmarkRow {
  platform: SocialPlatform;
  account: string;
  displayName?: string;
  postsAnalyzed?: number;
  category: BenchmarkCategory | null;
  qualified: boolean;
  metrics: Pick<AccountMetrics, "followers" | "medianViews" | "engagementRate" | "postsPerWeek" | "lastPublishedAt">;
  /** Share of the fetched posts on the confirmed niche (BENCHMARK-COVERAGE), 0–1; null when it cannot be said. */
  topicRelevance?: number | null;
}

/** "主题相关度：高" for at least half of the posts on the niche, 中 from a fifth, 低 below; nothing when unknown. */
export function relevanceLabel(value: number | null | undefined): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return `主题相关度：${value >= 0.5 ? "高" : value >= 0.2 ? "中" : "低"}`;
}

export const CATEGORY_LABELS: Record<BenchmarkCategory, string> = {
  head_reference: "头部账号", imitable: "和你体量差不多", fast_rising: "近期起号快",
};

export const COLUMNS = [
  { key: "followers", label: "粉丝" },
  { key: "medianViews", label: "一条一般多少播放" },
  { key: "engagementRate", label: "互动率" },
  { key: "postsPerWeek", label: "更新频率" },
  { key: "lastPublishedAt", label: "最近更新" },
] as const;
export type ColumnKey = typeof COLUMNS[number]["key"];

const valid = (value: number | null): value is number => value !== null && Number.isFinite(value) && value >= 0;
const trim = (value: number, digits: number) => value.toFixed(digits).replace(/\.0+$|(\.\d*?)0+$/, "$1");

/** Chinese count units: 9,800 · 1.2 万 · 3.4 亿. */
export function formatCount(value: number | null, digits = 1): string {
  if (!valid(value)) return MISSING_TEXT;
  if (value >= 1e8) return `${trim(value / 1e8, digits)} 亿`;
  if (value >= 1e4) return `${trim(value / 1e4, digits)} 万`;
  return Math.round(value).toLocaleString("en-US");
}

export function formatRate(value: number | null): string {
  return valid(value) ? `${trim(value * 100, value * 100 >= 10 ? 1 : 2)}%` : MISSING_TEXT;
}

export function formatFrequency(value: number | null): string {
  return valid(value) ? `每周 ${trim(value, 1)} 条` : MISSING_TEXT;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Calendar date plus how long ago, e.g. "2026-10-12（3 天前）". */
export function formatLastUpdate(value: string | null, now: Date): string {
  const ms = value === null ? Number.NaN : Date.parse(value);
  if (!Number.isFinite(ms)) return MISSING_TEXT;
  // The UTC calendar date: the coach reads the same ISO timestamp, so the table and the coach name the same day.
  const date = new Date(ms).toISOString().slice(0, 10);
  const days = Math.max(0, Math.floor((now.getTime() - ms) / DAY_MS));
  return `${date}（${days === 0 ? "今天" : `${days} 天前`}）`;
}

export function cellText(row: BenchmarkRow, key: ColumnKey, now: Date): string {
  const { metrics } = row;
  switch (key) {
    // YouTube only publishes rounded counts (Owner 2026-10-23): say so instead of showing them as exact.
    case "followers": return row.platform === "youtube" && valid(metrics.followers.value)
      ? `约 ${formatCount(metrics.followers.value, 2)}（YouTube 只公开约数）` : formatCount(metrics.followers.value);
    case "medianViews": return formatCount(metrics.medianViews.value);
    case "engagementRate": return formatRate(metrics.engagementRate.value);
    case "postsPerWeek": return formatFrequency(metrics.postsPerWeek.value);
    case "lastPublishedAt": return formatLastUpdate(metrics.lastPublishedAt.value, now);
  }
}

/** A cell with a value carries its refs; a missing one carries none. */
export function cellRefs(row: BenchmarkRow, key: ColumnKey): string[] {
  const metric = row.metrics[key];
  return metric.value === null ? [] : metric.refs;
}

/** The evidence record a ref points into: "e1#3" → "e1". */
export const evidenceOf = (ref: string): string => ref.split("#")[0] ?? ref;

/** Use the same label on the table and its evidence list. A channel ID is an identifier, not a name. */
export function benchmarkLabel(row: Pick<BenchmarkRow, "platform" | "account" | "displayName">, index: number) {
  const name = row.displayName?.trim();
  if (row.platform !== "youtube") return name || row.account;
  if (name && !/^UC[\w-]{22}(?:$| · )/.test(name)) return name;
  // A saved candidate can have an activity note appended to the missing name.
  const note = name?.startsWith(row.account + " · ") ? name.slice(row.account.length) : "";
  return row.account.startsWith("@") ? row.account : `频道 ${index + 1}（未获取名称）${note}`;
}

export interface SourceEntry { number: number; evidenceId: string; account: string }

/**
 * Numbers every evidence record the table cites, in reading order (row by row, column by column), so each cell
 * can show "[1]" and the footer can say what [1] is.
 */
export function numberSources(rows: BenchmarkRow[]): { entries: SourceEntry[]; numberOf: (ref: string) => number | undefined } {
  const numbers = new Map<string, number>();
  const entries: SourceEntry[] = [];
  for (const [index, row] of rows.entries()) {
    for (const column of COLUMNS) {
      for (const ref of cellRefs(row, column.key)) {
        const evidenceId = evidenceOf(ref);
        if (numbers.has(evidenceId)) continue;
        numbers.set(evidenceId, entries.length + 1);
        entries.push({ number: entries.length + 1, evidenceId, account: `${platformLabel(row.platform)} ${benchmarkLabel(row, index)}` });
      }
    }
  }
  return { entries, numberOf: ref => numbers.get(evidenceOf(ref)) };
}

/** Distinct source numbers of one cell, ascending. */
export function cellSourceNumbers(row: BenchmarkRow, key: ColumnKey, numberOf: (ref: string) => number | undefined): number[] {
  const found = cellRefs(row, key).map(numberOf).filter((n): n is number => n !== undefined);
  return [...new Set(found)].sort((a, b) => a - b);
}
