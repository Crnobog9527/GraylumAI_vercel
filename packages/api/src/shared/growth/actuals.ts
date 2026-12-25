/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { localDate } from './calendar';
import type { PlatformActual } from './goals';
import type { GrowthSummary } from './contract';
import type { GrowthPlatform } from './platforms';

type Facts = Pick<GrowthSummary, 'days' | 'daysFrom' | 'undated' | 'connections' | 'publications' | 'stage'>;

/**
 * What a platform reached between two days (both included), and whether that is everything. Used for goals, weeks and the calendar
 * month alike, so no page decides on its own when a number may be shown as final. Not complete when: the account is not connected or
 * was never read, a post has no number or no date, a publication went out whose numbers have not been found yet, or the read does
 * not reach back that far. A pretend publication never counts.
 */
export function platformActual(facts: Facts, platform: GrowthPlatform, from: string, to: string): PlatformActual {
  const days = facts.days.filter(row => row.platform === platform && row.on >= from && row.on <= to);
  const known = days.filter(row => row.value !== null);
  const connected = facts.connections.some(row => row.platform === platform && row.status === 'connected' && row.lastSuccessAt !== null);
  const zone = facts.stage?.timeZone ?? 'UTC';
  const waiting = facts.publications.some(row => {
    if (row.platform !== platform || row.simulated || row.postId !== null) return false;
    if (row.state === 'unknown') return true;
    if (row.state !== 'published') return false;
    const on = row.publishedAt === null ? null : localDate(row.publishedAt, zone);
    return on === null || (on >= from && on <= to);
  });
  const complete = connected && !waiting && facts.daysFrom <= from && days.every(row => row.unread === 0)
    && !facts.undated.some(row => row.platform === platform);
  const value = known.reduce((sum, row) => sum + (row.value ?? 0), 0);
  // Nothing read at all is "no data"; a complete read without posts is a real zero.
  return { platform, value: known.length > 0 || complete ? value : null, complete };
}
