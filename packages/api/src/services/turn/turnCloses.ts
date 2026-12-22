/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { logger } from '../../lib/logger';
import type { CloseKind } from './db';

/** How a turn that stopped with a code closes: its close kind and whether everything is refunded (shared by every turn kind). */
export const CLOSES: Record<string, { kind: CloseKind; refundAll: boolean }> = {
  TURN_TOMBSTONED: { kind: 'erased', refundAll: false },
  TURN_CALL_UNKNOWN: { kind: 'interrupted', refundAll: false },
  TURN_PROVIDER_402: { kind: 'failed', refundAll: true },
  TURN_CALL_DENIED: { kind: 'failed', refundAll: true },
  TURN_PROVIDER_BUSY: { kind: 'failed', refundAll: true },
  TURN_PROVIDER_LIMIT_UNAVAILABLE: { kind: 'failed', refundAll: true },
  TURN_INPUT_TOO_LARGE: { kind: 'failed', refundAll: true },
  TURN_NEW_CALLS_PAUSED: { kind: 'failed', refundAll: true },
  TURN_RATE_LIMITED: { kind: 'failed', refundAll: true },
  TURN_LIMIT_UNAVAILABLE: { kind: 'failed', refundAll: true },
  TURN_USAGE_CONFIGURATION_REQUIRED: { kind: 'failed', refundAll: true },
  TURN_INSUFFICIENT_CREDITS: { kind: 'failed', refundAll: true },
};
/**
 * The whole answer of a turn was streamed and its closing write then failed, so the turn saved nothing. It is closed like any
 * other failure that saved nothing: failed, refunded in full (Owner 2026-11-11: a turn whose answer was not saved does not
 * charge the user, Graylum bears the cost; this replaces, for this case, the 2026-10-12 "not refunded on the spot").
 * It must stay rare: a request that could make its own closing write fail would be free every time (deep review 2026-11-11,
 * finding 2, closed by storableText.ts at both ends of a turn). So every one is an error in the log, by fixed codes only, and a
 * burst of them reaches the Owner through the error-spike alert.
 */
export function noteUnsavedAnswer(kind: string, turnId: number, code: string): void {
  logger.error('ai', 'turn_answer_unsaved', { kind, turnId, code });
}
/** A refusal of the new-work gate as a turn code: the administrator's pause, a minute or day limit, limits unavailable, or the
 * content check. */
export const GATE_CODES = { paused: 'TURN_NEW_CALLS_PAUSED', call_limited: 'TURN_RATE_LIMITED', limit_unavailable: 'TURN_LIMIT_UNAVAILABLE',
  usage_configuration_required: 'TURN_USAGE_CONFIGURATION_REQUIRED', content_blocked: 'TURN_CONTENT_BLOCKED' } as const;
