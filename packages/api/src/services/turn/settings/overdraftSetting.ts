/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';
import { logger } from '../../../lib/logger';
import { rowFor, type ConfigurationRows } from './settingsRows';

/*
 * BILL-ACTUAL overdraft (Owner 2026-12-09: "最多允许用户透支 10 积分"; "这个机制不要写进硬编码行不行？你直接把它加在我的管理后台，
 * 让我们随时调整"): how many credits a call's output may run past the balance, borne by Graylum and never owed by the user. The
 * admin card «每轮最多透支积分» saves it (adminOverdraft.ts); a turn reads it with the rest of its admission settings (one query) and
 * freezes it in policy.overdraftCredits, so a change reaches only turns opened after it. 100 is only a guard against a slip of the
 * finger; turn_open checks the same range.
 */
export const OVERDRAFT_KEY = 'billing_overdraft_credits';
export const OVERDRAFT_DEFAULT = 10;
export const OVERDRAFT_MAX = 100;
export const overdraftCreditsSchema = z.number().int().min(0).max(OVERDRAFT_MAX);

/** The stored value, or null when it is not a whole number of credits from 0 to 100 (a JSON number or its digits as text). */
export function parseOverdraft(value: unknown): number | null {
  const number = typeof value === 'string' && /^\d{1,3}$/.test(value.trim()) ? Number(value.trim()) : value;
  const parsed = overdraftCreditsSchema.safeParse(number);
  return parsed.success ? parsed.data : null;
}

/** The overdraft a new turn freezes, from its admission configuration rows. Missing, unreadable or invalid: 10, and a warning. */
export function readOverdraftCredits(configuration: ConfigurationRows): number {
  const row = rowFor(configuration, OVERDRAFT_KEY);
  const value = row.error || !row.data ? null : parseOverdraft(row.data.value);
  if (value !== null) return value;
  logger.warn('api', 'billing_overdraft_default_used', {
    reason: row.error ? 'read_failed' : row.data ? 'invalid' : 'missing', overdraftCredits: OVERDRAFT_DEFAULT,
  });
  return OVERDRAFT_DEFAULT;
}
