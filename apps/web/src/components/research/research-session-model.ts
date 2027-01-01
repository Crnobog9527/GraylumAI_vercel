/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// RT-5 phase 2: research in the positioning conversation. The Agent turn stream reports each research call
// (running, then its end state) and each selection card as it happens; the stream is display only, so cards are
// read back through `research.cards` (a reload, another tab) and calls are kept for as long as this page lives.
// Pure functions only.
import type { ResearchTurnEvent } from "../../../../../packages/api/src/shared/researchTurn";
import type { BenchmarkRow } from "./benchmark-table-model";
import { platformLabel, type ResearchCall } from "./research-model";
import type { CardConfirmation, SelectionCard } from "./selection-card-model";

export type ResearchEvent = ResearchTurnEvent;

/** Research calls this page saw, per execution, in the order they started. */
export type CallsByExecution = ReadonlyMap<string, readonly ResearchCall[]>;

/** Same cap as the server (`RESEARCH_EVENT_LIMIT`): a turn never shows more calls than its stream could carry. */
export const MAX_CALLS_PER_EXECUTION = 128;

export function isResearchEvent(event: { type: string }): event is ResearchEvent {
  return event.type === "research_call" || event.type === "research_card" || event.type === "research_continue";
}

/** A discovery round the host said goes on in the next reply (`research_continue`), with the turn that said so. */
export interface ResearchContinuation { executionId: string; discoveryId: string }

/**
 * The continuation once its turn's own `result` arrived: kept only when that turn completed normally. A turn the user
 * stopped, that was cancelled or paused, or whose stream ended without a result never continues on its own.
 */
export function continuationAfterResult(pending: ResearchContinuation | null, executionId: string,
  result: { state?: string; stopped?: boolean; completeness?: string }): { keep: boolean } {
  if (!pending || pending.executionId !== executionId) return { keep: false };
  return { keep: result.state === "completed" && result.stopped !== true && result.completeness !== "stopped" };
}
/**
 * Replies the page sends on the user's behalf to finish one discovery round (Owner 2026-10-23, 3 A). A round needs at
 * most 80 lookups at 26 a reply, so 4 suffice; past the limit the user replies "继续" themselves.
 */
export const AUTO_CONTINUE_LIMIT = 6;
export const AUTO_CONTINUE_INPUT = "继续搜索对标账号";

/**
 * What to do about the latest continuation: send it once its turn is over and the conversation takes a message, never
 * twice for one turn, and not past the limit for one round.
 */
export function autoContinueDecision(continuation: ResearchContinuation | null, sentFor: ReadonlySet<string>,
  sentPerRound: ReadonlyMap<string, number>, disabled: boolean): "send" | "wait" | "limit" | "none" {
  if (!continuation || sentFor.has(continuation.executionId)) return "none";
  if ((sentPerRound.get(continuation.discoveryId) ?? 0) >= AUTO_CONTINUE_LIMIT) return "limit";
  return disabled ? "wait" : "send";
}

/** The unfinished round the host stored for this session (`research.unfinishedRound`): what a reload cannot lose. */
export interface StoredRound { discoveryId: string; executionId: string; replies: number }

/** The stored round when the answer is well formed, null otherwise (no round, or a shape this page does not know). */
export function storedUnfinishedRound(value: unknown): StoredRound | null {
  if (!value || typeof value !== "object") return null;
  const { discoveryId, executionId, replies } = value as Record<string, unknown>;
  return typeof discoveryId === "string" && typeof executionId === "string" && typeof replies === "number"
    && Number.isInteger(replies) && replies > 0 ? { discoveryId, executionId, replies } : null;
}

/**
 * The continuation to act on: the stream's live signal while this page has it, otherwise the host's stored round. A
 * reload or a lost connection mid-round drops the live signal, and nothing else would ever continue that round. Both name
 * the turn that ran out, so one turn is sent once whichever path reports it.
 */
export function continuationToSend(live: ResearchContinuation | null, stored: StoredRound | null): ResearchContinuation | null {
  return live ?? (stored ? { executionId: stored.executionId, discoveryId: stored.discoveryId } : null);
}

/**
 * Replies sent per round: this page's own count, never below what the host saw (its first reply was the user's own, the
 * rest followed on): a reload empties the page's count, not the round's.
 */
export function roundCounts(local: ReadonlyMap<string, number>, stored: StoredRound | null): ReadonlyMap<string, number> {
  if (!stored) return local;
  const merged = new Map(local);
  merged.set(stored.discoveryId, Math.max(local.get(stored.discoveryId) ?? 0, stored.replies - 1));
  return merged;
}

/**
 * One `research_call` event applied: a new call is appended, a later state of a known call replaces it in place
 * (a paused call resumes with the same id: running → succeeded). A finished call never goes back to running.
 * Returns the same map when nothing changed.
 */
export function withResearchCall(calls: CallsByExecution, executionId: string,
  event: Extract<ResearchEvent, { type: "research_call" }>): CallsByExecution {
  const call: ResearchCall = { ...event };
  delete (call as Partial<typeof event>).type;
  const list = calls.get(executionId) ?? [];
  const index = list.findIndex(item => item.callId === call.callId);
  let next: ResearchCall[];
  if (index < 0) {
    if (list.length >= MAX_CALLS_PER_EXECUTION) return calls;
    next = [...list, call];
  } else {
    const old = list[index]!;
    if (old.state !== "running" && call.state === "running") return calls;
    if (sameCall(old, call)) return calls;
    next = list.map((item, at) => at === index ? call : item);
  }
  const map = new Map(calls);
  map.set(executionId, next);
  return map;
}

const sameCall = (a: ResearchCall, b: ResearchCall) =>
  a.state === b.state && a.query === b.query && a.platform === b.platform && a.dataKind === b.dataKind
  && a.evidenceId === b.evidenceId && a.credits === b.credits;

/** A `research.cards` row: the host's card plus its stored confirmation, if any. */
export type StoredCard = { cardId: string; minSelect: number; maxSelect: number; confirmationId: string | null } & (
  | { kind: "keywords"; options: { id: string; text: string }[]; items: string[] | null }
  | { kind: "candidates"; items: { id: string; platform: string; account: string; evidenceRef: string }[] | null;
      options: { id: string; platform: string; account: string; evidenceRef: string; label?: string; selectable: boolean }[] }
);

export interface SessionCard { card: SelectionCard; confirmation: CardConfirmation | null }

/**
 * Stored cards → what the card components take. A candidate card is a follow-up when an earlier candidate card
 * of the session exists (the host only creates one after the first card's picks fell short); the stored row has
 * no flag for it. Rows whose platform is not a known one are kept: the component shows the raw value.
 */
export function toSessionCards(rows: readonly StoredCard[]): SessionCard[] {
  let candidatesSeen = 0;
  return rows.map(row => {
    if (row.kind === "keywords") {
      const card: SelectionCard = { cardId: row.cardId, kind: "keywords", minSelect: row.minSelect, maxSelect: row.maxSelect,
        options: row.options };
      const confirmation: CardConfirmation | null = row.confirmationId && row.items
        ? { cardId: row.cardId, confirmationId: row.confirmationId, kind: "keywords", items: row.items } : null;
      return { card, confirmation };
    }
    const followUp = candidatesSeen++ > 0;
    const card = { cardId: row.cardId, kind: "candidates", minSelect: row.minSelect, maxSelect: row.maxSelect,
      options: row.options, ...(followUp ? { followUp } : {}) } as SelectionCard;
    const confirmation = row.confirmationId && row.items
      ? { cardId: row.cardId, confirmationId: row.confirmationId, kind: "candidates", items: row.items } as CardConfirmation
      : null;
    return { card, confirmation };
  });
}

/** Cards the user still has to answer. */
export const openCards = (cards: readonly SessionCard[]) => cards.filter(item => !item.confirmation);

/** A `research.benchmarks` row (0282 `research_user_benchmarks`): host-computed numbers with their evidence refs. */
export interface StoredBenchmark {
  postsAnalyzed?: number;
  displayName?: string;
  platform: string; account: string; followers: number | null; medianViews: number | null; engagementRate: number | null;
  postsPerWeek: number | null; lastPublishedAt: string | null; category: BenchmarkRow["category"]; qualified: boolean;
  fetchedAt: string;
  /** BENCHMARK-COVERAGE (0357): share of fetched posts on the confirmed niche, 0–1; absent or null when unknown. */
  topicRelevance?: number | null;
  /** Evidence refs (`<research operation id>#<item>`) each displayed number was computed from. */
  refs: Record<"followers" | "medianViews" | "engagementRate" | "postsPerWeek" | "lastPublishedAt", string[]>;
}

/** The report needs this many qualified benchmarks of the session (0268 `research_benchmark_required`, positioning). */
export const REPORT_MIN_QUALIFIED = 3;

/**
 * Stored rows → table rows. Each number keeps the refs the host stored, so the table can cite its source; a null
 * stays missing (the table shows no source for it). The latest fetch time is returned for the table's note.
 */
export function toBenchmarkRows(items: readonly StoredBenchmark[]): { rows: BenchmarkRow[]; fetchedAt: string | null } {
  const rows = items.map(item => {
    const metric = (value: number | null, key: keyof StoredBenchmark["refs"]) => ({ value, refs: item.refs[key] ?? [] });
    return {
    ...(item.displayName ? { displayName: item.displayName } : {}),
    platform: item.platform as BenchmarkRow["platform"], account: item.account, category: item.category, qualified: item.qualified,
    ...(Number.isSafeInteger(item.postsAnalyzed) && item.postsAnalyzed! >= 0 ? { postsAnalyzed: item.postsAnalyzed } : {}),
    topicRelevance: item.topicRelevance ?? null,
    metrics: { followers: metric(item.followers, "followers"), medianViews: metric(item.medianViews, "medianViews"),
      engagementRate: metric(item.engagementRate, "engagementRate"), postsPerWeek: metric(item.postsPerWeek, "postsPerWeek"),
      lastPublishedAt: { value: item.lastPublishedAt, refs: item.refs.lastPublishedAt ?? [] } },
    };
  });
  const times = items.map(item => Date.parse(item.fetchedAt)).filter(Number.isFinite);
  return { rows, fetchedAt: times.length > 0 ? new Date(Math.max(...times)).toISOString() : null };
}

/**
 * The mentor message the page sends right after a card is confirmed, so the coach goes on with the user's choice.
 * The host binds the confirmation itself (the tools only accept stored confirmation records); this text only says
 * what was chosen, in the user's words.
 */
export function researchConfirmedInput(confirmation: CardConfirmation): string {
  if (confirmation.kind === "keywords") return `我确认了这些关键词：${confirmation.items.join("、")}`;
  return `我选好了对标账号：${confirmation.items.map(item => `${platformLabel(item.platform)} ${item.account}`).join("、")}`;
}

/**
 * The mentor message sent with a refresh grant: it names the account in the user's words. The grant itself travels
 * as `researchRefreshId`; the host checks it and tells the model which account it covers.
 */
export function researchRefreshInput(platform: string, account: string): string {
  return `请重新读取对标账号 ${platformLabel(platform)} ${account} 的最新数据`;
}
