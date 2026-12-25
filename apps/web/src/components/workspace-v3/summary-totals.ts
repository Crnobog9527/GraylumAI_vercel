/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { PLATFORMS } from './platforms';
import type { BrandSummary, PlatformId, PlatformPublication, PlatformScope } from './workspace-types';

/**
 * The shell's numbers, worked out from the summary. "This month" is the calendar month of the day the numbers were read; a post
 * counts in the month it was published, with its latest total. A failed or scheduled publication is not published. Views and
 * impressions (X) are two numbers and stay two: nothing here adds them together.
 */

/** A total over posts. null: no post gave a number, which is not zero. `missing`: posts left out because they gave none. */
export interface Total { value: number | null; posts: number; missing: number }

export function monthRange(asOf: string): { prefix: string; label: string } {
  const [, year, month] = /^(\d{4})-(\d{2})-\d{2}$/.exec(asOf) ?? [];
  if (!year || !(Number(month) >= 1 && Number(month) <= 12)) return { prefix: '', label: '' };
  const last = new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
  return { prefix: `${year}-${month}-`, label: `${Number(month)}月1日–${Number(month)}月${last}日` };
}

function total(posts: readonly PlatformPublication[], of: 'reach' | 'likes'): Total {
  const known = posts.map(post => post[of]).filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  return { value: known.length ? known.reduce((sum, value) => sum + value, 0) : null, posts: posts.length, missing: posts.length - known.length };
}

function publishedThisMonth(brand: BrandSummary, asOf: string, wanted: (platform: PlatformId) => boolean) {
  const { prefix } = monthRange(asOf);
  const connected = brand.platforms.map(account => account.platform);
  const counts = ({ platform, status, publishedOn }: PlatformPublication) => prefix !== '' && status === 'published'
    && publishedOn?.startsWith(prefix) === true && connected.includes(platform) && wanted(platform);
  return brand.works.map(work => work.publications.filter(counts)).filter(posts => posts.length > 0);
}

/** A partial or older read cannot confirm that this month is empty today. */
export function unreadPlatforms(brand: BrandSummary, scope: PlatformScope, asOf: string): PlatformId[] {
  return brand.platforms.filter(({ platform, readOn }) => (scope === 'all' || platform === scope) && readOn !== asOf)
    .map(account => account.platform);
}
/** What a month without a post says: not known, or none up to the day it was read. */
export function noPosts(brand: BrandSummary, platform: PlatformId, asOf: string): string {
  const readOn = brand.platforms.find(account => account.platform === platform)?.readOn ?? null;
  const { prefix } = monthRange(asOf);
  if (!prefix || !readOn?.startsWith(prefix) || readOn > asOf) return `这个月的作品${NO_DATA}`;
  return readOn < asOf ? `截至${Number(readOn.slice(5, 7))}月${Number(readOn.slice(8))}日还没发` : '这个月还没发';
}

/** One platform's card: its posts of this month and what they have so far. */
export function platformMonth(brand: BrandSummary, platform: PlatformId, asOf: string): { posts: number; reach: Total; likes: Total } {
  const posts = publishedThisMonth(brand, asOf, id => id === platform).flat();
  return { posts: posts.length, reach: total(posts, 'reach'), likes: total(posts, 'likes') };
}

/** The month over the platforms in view. A work on three platforms is one work. A kind no platform in view reports is null. */
export function scopeMonth(brand: BrandSummary, scope: PlatformScope, asOf: string): { works: number; views: Total | null; impressions: Total | null } {
  const inScope = (id: PlatformId) => scope === 'all' || id === scope;
  const works = publishedThisMonth(brand, asOf, inScope);
  const kind = (reach: 'views' | 'impressions') => brand.platforms.some(({ platform }) => inScope(platform) && PLATFORMS[platform].reach === reach)
    ? total(works.flat().filter(post => PLATFORMS[post.platform].reach === reach), 'reach') : null;
  return { works: works.length, views: kind('views'), impressions: kind('impressions') };
}

/** All platforms' followers, with how many platforms gave a number. */
export function fansTotal(brand: BrandSummary): { value: number | null; known: number } {
  const known = brand.platforms.map(account => account.fans).filter((fans): fans is number => typeof fans === 'number' && Number.isFinite(fans));
  return { value: known.length ? known.reduce((sum, fans) => sum + fans, 0) : null, known: known.length };
}

export const NO_DATA = '暂无数据';
/** In full below 100,000, then 「12.3 万」. */
export function formatNumber(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return NO_DATA;
  return Math.abs(value) < 100_000 ? value.toLocaleString('en-US') : `${Math.trunc(value / 1000) / 10} 万`;
}
/** What a platform's month leaves out, by the platform's own words for its numbers. null: every number shown is whole (or says 暂无数据 itself). */
export function leftOut(platform: PlatformId, { reach, likes }: { reach: Total; likes: Total }): string | null {
  const parts = ([[reach, PLATFORMS[platform].monthReach], [likes, PLATFORMS[platform].monthLikes]] as const)
    .filter(([total]) => total.value !== null && total.missing > 0).map(([total, what]) => `${what}有 ${total.missing} 条`);
  return parts.length ? `${parts.join('、')}${NO_DATA}，没算进去` : null;
}
export const formatChange = (value: number | null) => typeof value === 'number' && value > 0 ? `+${formatNumber(value)}` : formatNumber(value);
