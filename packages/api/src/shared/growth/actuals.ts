/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { PlatformActual } from './goals';
import type { GrowthSummary } from './contract';
import type { GrowthPlatform } from './platforms';

type Facts = Pick<GrowthSummary, 'today' | 'days' | 'daysFrom' | 'undated' | 'connections' | 'waiting'>;

/**
 * What a platform reached between two days (both included), and whether that is everything. Used for goals, weeks and the calendar
 * month alike, so no page decides on its own when a number may be shown as final. Not complete when: the account is not connected,
 * was never read to its end, or was last read before a period that is over had ended; a post has no number or no date; a publication
 * went out whose numbers have not been found yet; or the summary does not reach back that far. A pretend publication never counts.
 */
export function platformActual(facts: Facts, platform: GrowthPlatform, from: string, to: string): PlatformActual {
  const days = facts.days.filter(row => row.platform === platform && row.on >= from && row.on <= to);
  const known = days.filter(row => row.value !== null);
  const accounts = facts.connections.filter(row => row.platform === platform && row.status === 'connected');
  const connected = accounts.length > 0
    && accounts.every(row => row.readThrough !== null && (to >= facts.today || row.readThrough >= to));
  const waiting = facts.waiting.some(row => row.platform === platform && (row.on === null || (row.on >= from && row.on <= to)));
  const complete = connected && !waiting && facts.daysFrom <= from && days.every(row => row.unread === 0)
    && !facts.undated.some(row => row.platform === platform);
  const value = known.reduce((sum, row) => sum + (row.value ?? 0), 0);
  // Nothing read at all is "no data"; a complete read without posts is a real zero.
  return { platform, value: known.length > 0 || complete ? value : null, complete };
}
