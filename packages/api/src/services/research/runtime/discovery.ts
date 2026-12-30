/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';
import { aggregateAuthors, classifyAccount, searchActivity, selectCandidates, type ScoredAccount } from '../benchmark/classify';
import { accountMetrics, distinctPosts, newestPublished, type EvidenceItem } from '../benchmark/metrics';
import { offTopic } from '../benchmark/relevance';
import { BENCHMARK_ROUTE_KINDS } from '../vendors/config';
import { authorizeDiscoverStart } from '../tools/authorize';
import { canonicalAccount } from '../tools/accountLinks';
import { toolEnvelope } from '../tools/envelope';
import { comingSoonResult } from '../tools/comingSoon';
import type { ResearchToolArgs } from '../tools/schemas';
import { SUPPLIER_UNAVAILABLE_REASON, supplierUnavailable, type ResearchCandidateOption } from '../../../shared/researchTurn';
import type { ResearchItem, SocialPlatform } from '../vendors/types';
import { executeResearchCall, socialRequest, stableResearchId, type ResearchToolContext, type ToolAllowance } from './toolContext';
import type { DiscoveryRecord } from './store';
import { requestIdentity, type SupplierRequest } from './subcall';
import { shortfallNotice } from './shortfall';
import type { CachedProfile } from './profileCache';
import { swallow } from '../../../lib/swallow';
import { createHash } from 'node:crypto';
import { deepen, discoveryCap, discoveryCoverage, total, type PlatformCoverage } from './discoveryLayers';

const itemSchema = z.object({ url: z.string().optional(), fields: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  missing: z.array(z.string()) });
/** The cached profiles a round used, kept in its cursor with their slots (see discover). */
const CACHED_PROFILES_MAX_BYTES = 12_000;
const savedCachedProfile = z.object({ slot: z.number().int().nonnegative(), key: z.string(), profile: itemSchema, fetchedAt: z.string() });
type SavedCachedProfile = z.infer<typeof savedCachedProfile>;
const savedCachedProfiles = (cursor: Record<string, unknown>): SavedCachedProfile[] => {
  const parsed = z.array(savedCachedProfile).safeParse(cursor.cachedProfiles);
  return parsed.success ? parsed.data : [];
};
const cachedProfilesBytes = (used: ReadonlyMap<number, SavedCachedProfile>) => JSON.stringify([...used.values()]).length;
interface FoundAccount extends ScoredAccount { platform: SocialPlatform; account: string; evidenceRef: string; name?: string }
interface StepResult {
  items: ResearchItem[]; operationId: string; complete: boolean; stopped: boolean;
  reason?: string; budget?: boolean;
  /** The supplier answered that it cannot serve us (402, 401/403, 429, 5xx): not "no results" and not about the keywords. */
  supplierDown?: boolean;
  /** When the supplier answered, and whether this call sent the request now (a replayed operation did not). */
  fetchedAt?: string; fresh?: boolean;
  /** A keyword search's next page (BENCHMARK-COVERAGE), from the answer or the saved operation. */
  nextCursor?: string;
}

const CARD_SHOWN_NEXT_STEP = '候选卡已经显示给用户：请用户在卡上勾选并确认，确认后再取数。不要说没有候选卡。';

/** The supplier's display name for a card label: one line, no control characters, never longer than 30 characters. */
export function accountName(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const name = Array.from(value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim()).slice(0, 30).join('').trimEnd();
    if (name) return name;
  }
  return undefined;
}

/**
 * The paid lookup that screens one author: the account profile where the platform's benchmark routes have one, otherwise
 * the route its followers come from. YouTube has no profile route; it reads the detail of one of the author's own videos
 * found by this search (the channel's subscriber label, BENCHMARK-COVERAGE #1290).
 */
function authorLookup(ctx: ResearchToolContext, platform: SocialPlatform, account: string, authorPosts: EvidenceItem[]) {
  const routes = BENCHMARK_ROUTE_KINDS[platform];
  if (!routes || routes.kinds.includes('account_profile')) return socialRequest(ctx, platform, 'account_profile', { account });
  if (routes.followersFrom !== 'post_detail') return socialRequest(ctx, platform, routes.followersFrom, { account });
  const postId = authorPosts.map(post => post.fields.id).find((id): id is string => typeof id === 'string');
  return postId ? socialRequest(ctx, platform, 'post_detail', { account, postId }) : null;
}

/** The supplier could not serve the round (round 13: TikHub answered 402): say so, never suggest other keywords or count it as a search. */
export const SUPPLIER_UNAVAILABLE_NEXT_STEP = '对标数据供应商暂时不可用（不是关键词的问题）。'
  + '如实告诉用户“对标数据暂时取不到，请稍后再试”；'
  + '不要建议换关键词，不要说已经搜完，也不要提“用现有对标先生成”。用户贴账号主页链接核对同样会受影响，稍后再试即可。';

/**
 * The round the supplier could not serve: it said so, the round ran to its end, and not one step of it brought anything back (no post, no
 * lead, no profile, no web page). A round whose search returned posts but whose profile lookups were refused got data: it is not this.
 */
export const supplierDownRound = (round: { supplierDown: boolean; stopped: boolean; shown: boolean; gotData: boolean }) =>
  round.supplierDown && !round.stopped && !round.shown && !round.gotData;

/** The next step when the user has said they have or will send no profile links (Owner 2026-11-27, pay2 seq 28). */
export const LINKS_DECLINED_NEXT_STEP = '告诉用户可以换一组关键词再搜一轮，或先按现有结果继续。用户说过没有或不想发账号主页链接：'
  + '不要提发链接、贴链接或以后补链接，也不要建议找别人要。';
/**
 * A round searched to the end without one selectable account (with any, the card is shown: Owner 2026-10-23). The way of
 * sending profile links is offered only to a user who has not declined them (Owner 2026-11-27).
 */
export function candidateShortage(linksDeclined = false) {
  return {
    message: '这一轮已经搜完，没有找到可选的对标账号。',
    nextStep: linksDeclined ? LINKS_DECLINED_NEXT_STEP
      : '告诉用户两条出路：换一组关键词再搜一轮，或直接发来想对标的账号主页链接（按链接取数核对，'
      + '核对合格的账号同样算对标）。搜过两轮仍找不到时，主要建议发链接，不要只让用户再搜。',
    availableCandidates: 0,
  };
}

/**
 * A round stopped before its end (this reply's lookups ran out): it is not a round yet and continues on the next reply, which
 * the page sends by itself (Owner 2026-10-23, 3 A); past its limit the page itself asks the user to reply.
 */
export const ROUND_UNFINISHED_NEXT_STEP = '这一轮搜索还没搜完，不算一轮。用一句话告诉用户正在扩大搜索、下一条回复会自动接着搜，'
  + '用户不用回复任何话；已经取过的数据不会重复取、不重复收费。不要让用户回复"继续"或别的话来催，不要说已经搜完，也不要建议换关键词。';

/** Authors whose profiles one scan batch reads; the first batch is read whole so the card can show up to 12. */
const AUTHOR_BATCH = 15;
/** Replies of one round the cursor remembers: a round needs at most a handful, the page stops auto-continuing at 6. */
const REPLIES_KEPT = 16;

/** The operation is the durable cursor. A crash after dispatch never causes another supplier request. */
async function step(ctx: ResearchToolContext, d: DiscoveryRecord, budget: ToolAllowance,
  index: number, request: SupplierRequest): Promise<StepResult> {
  let operationId = stableResearchId(d.discoveryId, String(index));
  let prior = await ctx.store.readOperation(operationId);
  // A prior answer's unsent plan cannot be rebound to this answer's billing run. Cancel under the
  // existing plan lock, verify it really stayed unsent, then contend for one stable successor id.
  for (let recovery = 0; recovery < 20; recovery += 1) {
    // readOperation already validates the original plan/link and recovers its receipt before returning
    // a result. Only prepared, cancelled or missing operations need the unsent-plan recovery below.
    if (prior && prior.state !== 'prepared' && prior.state !== 'cancelled') break;
    let plan = await ctx.store.readPlan(operationId);
    if (plan && plan.executionId !== ctx.executionId && (!prior || prior.state === 'prepared')) {
      await ctx.store.cancelUnsentPlan(operationId);
      prior = await ctx.store.readOperation(operationId);
      plan = await ctx.store.readPlan(operationId);
      if (prior?.state === 'prepared' || (!prior && !plan?.cancelled)) {
        return { operationId, items: [], complete: false, stopped: true, reason: 'NOT_DISPATCHED' };
      }
    }
    if (prior?.state !== 'cancelled' && !(plan?.cancelled && !prior)) break;
    operationId = stableResearchId(operationId, 'unsent-successor');
    prior = await ctx.store.readOperation(operationId);
    if (recovery === 19) return { operationId, items: [], complete: false, stopped: true, reason: 'NOT_DISPATCHED' };
  }
  if (prior && prior.identityHash !== requestIdentity(request)) {
    return { operationId, items: [], complete: false, stopped: true, reason: 'OPERATION_IDENTITY_MISMATCH' };
  }
  if (prior && prior.state !== 'prepared') {
    const parsed = z.array(itemSchema).safeParse(prior.result?.items);
    const saved = prior.result?.nextCursor;
    if (parsed.success && prior.state === 'succeeded') ctx.store.reuseOperation?.(operationId);
    return { operationId, items: parsed.success ? parsed.data : [],
      complete: prior.state === 'succeeded' && parsed.success, stopped: false,
      // A replayed operation keeps what the supplier said: a continued round must not turn an outage into "not enough candidates".
      ...(prior.result?.outcome === 'failed' && supplierUnavailable(typeof prior.result.reason === 'string' ? prior.result.reason : null)
        ? { supplierDown: true } : {}),
      ...(typeof prior.result?.fetchedAt === 'string' ? { fetchedAt: prior.result.fetchedAt } : {}),
      ...(typeof saved === 'string' ? { nextCursor: saved } : {}) };
  }
  // This reply's lookups or its time ran out: the round stops before planning anything and continues on the next reply.
  if (budget.left === 0 || ctx.lookupTime?.() === false) {
    return { operationId, items: [], complete: false, stopped: true, reason: 'ROUND_LIMIT', budget: true };
  }
  const outcome = await executeResearchCall(ctx, budget, request, operationId, 'benchmark_discover',
    { discoveryId: d.discoveryId }, d.discoveryId);
  if (outcome.sent && ['ok','partial'].includes(outcome.result.outcome)) ctx.store.reuseOperation?.(operationId);
  return { operationId, items: outcome.sent ? outcome.result.items : [],
    complete: outcome.sent && ['ok', 'partial'].includes(outcome.result.outcome), stopped: !outcome.sent,
    ...(outcome.sent && outcome.result.nextCursor ? { nextCursor: outcome.result.nextCursor } : {}),
    ...(outcome.sent ? { fresh: true, fetchedAt: outcome.result.fetchedAt } : {}),
    ...(outcome.sent && outcome.result.outcome === 'failed' && supplierUnavailable(outcome.result.reason) ? { supplierDown: true } : {}),
    ...(!outcome.sent ? { reason: outcome.stop, budget: outcome.budget } : {}) };
}

/**
 * A candidate's activity note on the card. Discovery never decides activity (Owner 2026-10-18; benchmark_fetch does), but a newest
 * found post older than 30 days says the account may have stopped (Owner 2026-11-28, "按 A 修"); it stays selectable.
 */
const activityStatus = (a: FoundAccount, now: Date) => (searchActivity(a.metrics, now) === 'stale' ? '可能停更' : '活跃度待核对');

/** Shows the card and returns how many options on it the user can tick (0: no card shown). */
async function card(ctx: ResearchToolContext, discoveryId: string, accounts: FoundAccount[], followUp: boolean, callId: string) {
  const chosen = followUp ? await ctx.store.selectedAccounts(discoveryId) : [];
  const keys = new Set(chosen.map(a => `${a.platform}:${a.account}`));
  const remaining = accounts.filter(a => !keys.has(a.key));
  const selection = selectCandidates(remaining, true, ctx.now());
  // The first card comes only from a round searched to the end (the caller), so fewer than candidatesMin means the keywords
  // found no more: show what there is (Owner 2026-10-23; the database checks the round is completed, 0343).
  if (selection.selectable.length === 0) return 0;
  const selectable = new Set(selection.selectable.map(a => a.key));
  const references = !followUp ? selection.headReferences.slice(0, 3) : [];
  const ordered = [...selection.selectable.slice(0, 12 - references.length), ...references] as FoundAccount[];
  const options: ResearchCandidateOption[] = ordered
    .map((a, i) => ({ id: `c${i}`, platform: a.platform, account: a.account, evidenceRef: a.evidenceRef,
      // The account id stays on the card's second line; the label leads with the readable name.
      label: a.classification.excluded === 'ACTIVE_CHECK_PENDING'
        ? `${a.name ?? a.account} · ${activityStatus(a, ctx.now())}` : a.name ?? a.account,
      selectable: selectable.has(a.key) }));
  const payload = { kind: 'candidates' as const, discoveryId, options: options.map(o => ({ ...o })),
    ...(followUp ? { followUp: true, minSelect: Math.min(options.length, Math.max(1, 3 - keys.size)) } : {}) };
  const cardId = stableResearchId(discoveryId, followUp ? callId : 'first-card');
  const saved = await ctx.store.readCard(cardId) ?? await ctx.store.createCard(cardId, payload);
  const savedOptions = saved.options as unknown as ResearchCandidateOption[];
  ctx.emit({ type: 'research_card', card: { ...saved, kind: 'candidates', options: savedOptions,
    ...(followUp ? { followUp: true } : {}) } });
  // Count what was emitted: head references take slots and a reused saved card may differ from this rebuild.
  return savedOptions.filter(option => option.selectable).length;
}

export async function discover(ctx: ResearchToolContext, args: ResearchToolArgs<'benchmark_discover'>,
  budget: ToolAllowance): Promise<string> {
  let d: DiscoveryRecord | null;
  if ('discoveryId' in args) d = await ctx.store.discoveryRead(args.discoveryId);
  else {
    const approved = await authorizeDiscoverStart(ctx.scope, args, ctx.store.authorization);
    if (!approved.ok) return toolEnvelope({ status: 'not_confirmed', reason: approved.reason });
    d = await ctx.store.discoveryStart(args.keywordConfirmationId, approved.platforms);
  }
  if (!d) return toolEnvelope({ status: 'not_confirmed', reason: 'DISCOVERY_NOT_FOUND' });
  // A discovery started before a platform was closed (Owner 2026-12-11) continues to the same free answer as a new one.
  const comingSoon = comingSoonResult({ platforms: d.platforms });
  if (comingSoon) return comingSoon;
  if (d.platforms.some(p => !socialRequest(ctx, p, 'keyword_posts', { keyword: d!.keywords[0] }))) {
    return toolEnvelope({ status: 'not_supported', reason: 'PLATFORM_NOT_VERIFIED' });
  }
  let index = 0;
  let complete = true;
  let stopped = false;
  let stopReason: string | undefined;
  let stopBudget = false;
  let supplierDown = false, gotData = false;
  const posts = new Map<SocialPlatform, EvidenceItem[]>();
  const found: FoundAccount[] = [];
  let authorCursor = 0;
  let authorLimit = z.number().int().positive().safeParse(d.cursor.authorLimit).data ?? AUTHOR_BATCH;
  const coverage = discoveryCoverage(d.platforms, d.keywords.length);
  // Every paid step of this discovery goes through here, in a fixed order, so a resumed call replays the same ids.
  const pay = async (platform: SocialPlatform, request: SupplierRequest, kind: keyof PlatformCoverage['spent']) => {
    const spent = coverage.platforms[platform]!;
    if (total(spent) >= discoveryCap(platform, d.platforms.length)) { spent.capReached = true; return null; }
    const result = await step(ctx, d, budget, index++, request);
    // Counted only when dispatched now or replayed from a saved operation: a step stopped before sending never happened.
    if (!result.stopped) spent.spent[kind] += 1;
    complete &&= result.complete;
    if (result.supplierDown) supplierDown = true;
    if (result.items.length > 0) gotData = true;
    if (result.stopped) {
      stopped = true;
      stopReason = result.reason;
      stopBudget = result.budget === true;
    }
    return result;
  };
  // Accounts whose profile this round has looked up (or tried to): each at most once.
  const screened = new Set<string>();
  // Authors passed over so far because none of their found posts names the niche, with those posts (review of #2063): judged again,
  // with every post found of theirs, when a later page or an account search finds them again.
  const unmatched = new Map<string, EvidenceItem[]>();
  const enough = () => selectCandidates(found, true).enough;
  // The shared profile cache (0493): profiles read within 24 hours by any search are not looked up (and not paid for) again. One batched
  // read per batch of authors, one batched write at the end; each cached lookup still takes its place in the operation order, so a
  // continued round replays the same ids (a slot that holds a saved operation is always replayed, never answered from the cache).
  const cacheHits = new Map<string, CachedProfile>(), cacheAsked = new Set<string>();
  // Every cached profile this round used is saved in the cursor with its slot: a continued round replays it from there, whatever the
  // shared cache holds by then (expired, unreadable), so the operation order, the caps and the result never change (review of #1679).
  const usedCached = new Map<number, SavedCachedProfile>(savedCachedProfiles(d.cursor).map(entry => [entry.slot, entry] as const));
  const cacheWrites = new Map<string, { platform: string; kind: string; rows: Array<{ account: string } & CachedProfile> }>();
  const cacheKind = (request: SupplierRequest) => request.vendor === 'tikhub' ? request.call.kind : null;
  const warm = async (batch: Array<{ platform: SocialPlatform; authorId: string; authorPosts: EvidenceItem[] }>) => {
    if (!ctx.profileCache) return;
    for (const platform of d.platforms) {
      const wanted = new Map<string, string>();
      for (const author of batch.filter(a => a.platform === platform)) {
        const account = canonicalAccount(platform, author.authorId);
        const request = account ? authorLookup(ctx, platform, account, author.authorPosts) : null;
        const kind = request ? cacheKind(request) : null;
        if (account && kind && !screened.has(`${platform}:${account}`) && !cacheAsked.has(`${platform}\n${kind}\n${account}`)) wanted.set(account, kind);
      }
      for (const kind of new Set(wanted.values())) {
        const accounts = [...wanted].filter(([, k]) => k === kind).map(([account]) => account);
        accounts.forEach(account => cacheAsked.add(`${platform}\n${kind}\n${account}`));
        const hits = await swallow('research_profile_cache_read_failed', ctx.profileCache.read(platform, kind, accounts),
          new Map<string, CachedProfile>(), { category: 'api' });
        for (const [account, hit] of hits) cacheHits.set(`${platform}\n${kind}\n${account}`, hit);
      }
    }
  };
  /** Turns one profile (looked up now, replayed, or cached) into a scored account of this round. */
  const addFound = (platform: SocialPlatform, account: string, authorId: string, label: string | null, authorPosts: EvidenceItem[],
    request: SupplierRequest, item: ResearchItem, ref: string) => {
    // A video detail speaks for its own channel only: a different channel's numbers never screen this author.
    if (request.vendor === 'tikhub' && request.call.kind === 'post_detail' && item.fields.authorId !== authorId) return;
    const metrics = accountMetrics({ profile: { ...item, ref }, posts: authorPosts }, ctx.now());
    const name = accountName(item.fields.name, label, platform === 'youtube' ? item.fields.author : undefined);
    found.push({ key: `${platform}:${account}`, platform, account, ...(name ? { name } : {}), evidenceRef: ref, metrics,
      classification: classifyAccount(metrics, ctx.config.recentGrowth, ctx.now(), 'discovery') });
  };
  /** One paid lookup that screens an author (or an account-search lead); each account at most once. */
  const screen = async (platform: SocialPlatform, authorId: string, label: string | null, authorPosts: EvidenceItem[]) => {
    const account = canonicalAccount(platform, authorId);
    if (!account || screened.has(`${platform}:${account}`)) return;
    // Owner 2026-11-28 (H, pay4): an author not one of whose found posts names the confirmed niche is no candidate, and is not looked up
    // (nor paid for). Decided from the replayed search pages only, so a continued round passes over the same authors.
    // Zero matches among all its found posts only: they are a sample, not the account's newest posts (the one-in-ten rule and the
    // newest 30 are the fetch's).
    const key = `${platform}:${account}`;
    const known = distinctPosts([...(unmatched.get(key) ?? []), ...authorPosts]);
    if (offTopic({ name: label, posts: known, keywords: d.keywords, minShare: 0, allPosts: true })) {
      unmatched.set(key, known);
      return;
    }
    unmatched.delete(key);
    const displayName = accountName(label);
    if (platform === 'youtube' && displayName) (ctx.channelNames ??= new Map()).set(account, displayName);
    const request = authorLookup(ctx, platform, account, authorPosts);
    if (!request) { complete = false; return; }
    const kind = cacheKind(request);
    const cacheKey = `${platform}\n${kind}\n${account}`;
    // A slot a cached profile took in an earlier reply is replayed from the cursor; else a live hit takes the slot if it holds no operation.
    const replayed = usedCached.get(index);
    const live = kind ? cacheHits.get(cacheKey) : undefined;
    let hit = replayed?.key === cacheKey ? replayed : undefined;
    if (!hit && !replayed && live && !await ctx.store.readOperation(stableResearchId(d.discoveryId, String(index)))) {
      const entry = { slot: index, key: cacheKey, profile: live.profile, fetchedAt: live.fetchedAt };
      // The cursor has room for only so many (it is one row of 64 KB with the found accounts): the rest are looked up like any author.
      if (cachedProfilesBytes(usedCached) + JSON.stringify(entry).length <= CACHED_PROFILES_MAX_BYTES) { usedCached.set(index, entry); hit = entry; }
    }
    if (hit) {
      index += 1; // the slot stays unused, so later steps keep their ids
      gotData = true;
      screened.add(`${platform}:${account}`);
      authorCursor += 1;
      const ref = `pc:${createHash('sha256').update(cacheKey).digest('hex').slice(0, 24)}#1`;
      addFound(platform, account, authorId, label, authorPosts, request, hit.profile, ref);
      return;
    }
    const result = await pay(platform, request, 'profiles');
    if (!result || result.stopped) return;
    screened.add(`${platform}:${account}`);
    authorCursor += 1;
    const profile = result.items[0];
    if (!profile) return;
    if (kind && result.fresh && result.complete && result.fetchedAt) {
      const entry = cacheWrites.get(`${platform}\n${kind}`) ?? { platform, kind, rows: [] };
      entry.rows.push({ account, profile, fetchedAt: result.fetchedAt });
      cacheWrites.set(`${platform}\n${kind}`, entry);
    }
    addFound(platform, account, authorId, label, authorPosts, request, profile, `${result.operationId}#1`);
  };
  const firstPages = new Map<string, { cursor?: string; fresh: number }>();
  for (const platform of d.platforms) {
    const entries: EvidenceItem[] = [];
    posts.set(platform, entries);
    for (const keyword of d.keywords) {
      const seen = new Set(entries.map(post => post.fields.authorId));
      const result = await pay(platform, socialRequest(ctx, platform, 'keyword_posts', { keyword })!, 'searches');
      if (!result || stopped) break;
      const page = result.items.map((item, i) => ({ ...item, ref: `${result.operationId}#${i + 1}` }));
      entries.push(...page);
      firstPages.set(`${platform}\n${keyword}`, { cursor: result.nextCursor,
        fresh: new Set(page.map(post => post.fields.authorId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0 && !seen.has(id))).size });
    }
    if (stopped) break;
  }
  if (!stopped) {
    // Rank across platforms, then spend at most the remaining discovery subcall cap on profiles.
    const authors = d.platforms.flatMap(platform => aggregateAuthors(posts.get(platform) ?? [], (posts.get(platform) ?? []).length)
      .map(author => ({ ...author, platform }))).sort((a, b) => b.appearances - a.appearances || b.interactions - a.interactions);
    let scanned = 0;
    // Too few candidates in this batch: widen the scan within this call's own allowance (a stop at the allowance saves the
    // wider limit; the next reply re-reads paid operations and continues), so a reply never ends a round early by itself.
    while (!stopped) {
      const batch = authors.slice(scanned, authorLimit);
      await warm(batch.map(author => ({ platform: author.platform, authorId: author.authorId,
        authorPosts: (posts.get(author.platform) ?? []).filter(p => p.fields.authorId === author.authorId) })));
      for (const author of batch) {
        // The eighth selectable account ends the scan, also inside the first batch: no further profile is looked up or paid for.
        if (enough()) break;
        await screen(author.platform, author.authorId, author.author,
          (posts.get(author.platform) ?? []).filter(p => p.fields.authorId === author.authorId));
        if (stopped) break;
      }
      scanned = authorLimit;
      if (stopped || enough() || authorLimit >= authors.length) break;
      authorLimit = Math.min(authorLimit + AUTHOR_BATCH, authors.length);
    }
  }
  // BENCHMARK-COVERAGE: still short of a card after every first-page author, search deeper before calling it a shortfall.
  // Deeper layers stop at the eighth selectable account (candidatesMin, Owner 2026-11-03: stop as soon as there are 8); once the round
  // is searched to the end, a card shows whatever is selectable, even below candidatesMin (Owner 2026-10-23).
  if (!stopped && !enough()) {
    await deepen({ ctx, d, posts, firstPages, coverage, pay, screen, enough, cardable: enough, warm, isStopped: () => stopped,
      unmatched: (platform, authorId) => unmatched.has(`${platform}:${canonicalAccount(platform, authorId)}`) });
  }
  // Authors still passed over at the end of this reply, per platform (an author a later page brought back on the niche is not one).
  for (const key of unmatched.keys()) {
    const spent = coverage.platforms[key.slice(0, key.indexOf(':')) as SocialPlatform];
    if (spent) spent.offTopic = (spent.offTopic ?? 0) + 1;
  }
  // Review of #2067: a candidate's newest found post is read from every post of it this round found, not only the ones it had when
  // it was screened (a later page may find a newer one), so the card's order and "可能停更" go by all of them. No lookup is repeated.
  const newestOf = new Map<string, EvidenceItem[]>();
  for (const [platform, entries] of posts) {
    for (const post of entries) {
      const account = typeof post.fields.authorId === 'string' ? canonicalAccount(platform, post.fields.authorId) : null;
      if (!account) continue;
      const own = newestOf.get(`${platform}:${account}`);
      if (own) own.push(post); else newestOf.set(`${platform}:${account}`, [post]);
    }
  }
  found.forEach((a, i) => {
    const newest = newestPublished(newestOf.get(a.key) ?? [], ctx.now());
    const known = a.metrics.lastPublishedAt.value === null ? Number.NEGATIVE_INFINITY : Date.parse(a.metrics.lastPublishedAt.value);
    if (newest.value === null || Date.parse(newest.value) <= known) return;
    found[i] = { ...a, metrics: { ...a.metrics, lastPublishedAt: newest,
      missing: a.metrics.missing.filter(field => field !== 'lastPublishedAt') } };
  });
  const resumable = stopReason === 'ROUND_LIMIT';
  // Which replies this round took (each reply once, also when one is replayed) and, while it waits for its next reply, the
  // reply that stopped it: the stream's own "goes on" signal is lost by a page reload, this is not (research_user_unfinished_round).
  const replies = [...new Set([...(Array.isArray(d.cursor.executions) ? d.cursor.executions : [])
    .filter((x): x is string => typeof x === 'string'), ctx.executionId])].slice(-REPLIES_KEPT);
  // Reconstruct from stable operations each time; the saved candidates support free follow-up cards.
  // The supplier could not serve the round and nothing came out of it: the round is saved but not counted (0492, Owner 2026-11-03).
  // The cache never decides the search: a write that fails costs only the next search a lookup.
  if (ctx.profileCache) {
    for (const entry of cacheWrites.values()) {
      await swallow('research_profile_cache_write_failed', ctx.profileCache.write(entry.platform, entry.kind, entry.rows), undefined, { category: 'api' });
    }
  }
  const down = supplierDownRound({ supplierDown, stopped, shown: false, gotData });
  await ctx.store.discoverySave(d.discoveryId, { accounts: found, attempted: index, authorCursor, authorLimit, executions: replies,
    ...(usedCached.size ? { cachedProfiles: [...usedCached.values()] } : {}),
    ...(stopped && resumable ? { continueFrom: ctx.executionId } : {}), ...(down ? { supplierDown: true } : {}) },
  stopped ? 'running' : 'completed');
  const onCard = stopped ? 0 : await card(ctx, d.discoveryId, found, false, '');
  const shown = onCard > 0;
  const insufficient = !stopped && !shown;
  const blockedWithoutData = stopped && !resumable && found.length === 0;
  // A round saved as completed (the same state 0320 counts as a round, partial supplier failures included) without a
  // candidate card: the host may now offer the shortfall choice (0320 decides).
  // A supplier-down round says so (above), not "searched to the end, nothing found".
  const shortfall = !stopped && !shown && !down ? await shortfallNotice(ctx) : undefined;
  // The round goes on in the next reply: tell the page (it continues on the user's behalf, plan §4.2 / PR-7).
  if (stopped && resumable) ctx.emit({ type: 'research_continue', discoveryId: d.discoveryId });
  return toolEnvelope({ ...(shortfall ? { shortfall } : {}), status: blockedWithoutData ? (stopBudget ? 'budget_exhausted' : 'unavailable')
    : down ? 'unavailable' : complete && shown ? 'ok' : 'partial',
    reason: stopped ? stopReason : down ? SUPPLIER_UNAVAILABLE_REASON : shown ? (complete ? null : 'DISCOVERY_PARTIAL')
      : complete ? 'NOT_ENOUGH_CANDIDATES' : 'DISCOVERY_PARTIAL',
    ...(down ? { message: '对标数据供应商暂时不可用。', nextStep: SUPPLIER_UNAVAILABLE_NEXT_STEP, availableCandidates: 0 }
      : insufficient ? candidateShortage(ctx.linksDeclined) : {}),
    // The host shows the card, not the model's text: say so, or the model may deny a card the user can see.
    ...(shown ? { candidateCard: { shown: true, selectable: onCard }, nextStep: CARD_SHOWN_NEXT_STEP }
      : { candidateCard: { shown: false } }),
    ...(stopped && resumable ? { nextStep: ctx.manualContinuation
      ? '本轮没搜完，不算一轮。搜索已暂停。告诉用户点击「继续搜索对标账号」会消耗积分。不要承诺自动继续。' : ROUND_UNFINISHED_NEXT_STEP } : {}),
    // What this round searched (code-counted): the coach says this, never its own guess at the coverage.
    coverage,
    discoveryId: d.discoveryId, continue: stopped && resumable,
    items: found.map(a => ({ fields: { platform: a.platform, account: a.account, ...(a.name ? { name: a.name } : {}),
      evidenceRef: a.evidenceRef,
      category: a.classification.excluded === 'ACTIVE_CHECK_PENDING'
        ? 'activity_pending' : a.classification.category ?? 'excluded',
      ...(a.classification.excluded === 'ACTIVE_CHECK_PENDING' ? { activityStatus: activityStatus(a, ctx.now()) } : {}) },
    missing: a.metrics.missing })) });
}

export async function moreCandidates(ctx: ResearchToolContext, discoveryId: string, callId: string) {
  const d = await ctx.store.discoveryRead(discoveryId);
  if (!d) return toolEnvelope({ status: 'not_confirmed', reason: 'DISCOVERY_NOT_FOUND' });
  // A follow-up only replaces accounts picked from a confirmed card; it never stands in for a round's first card.
  if ((await ctx.store.selectedAccounts(discoveryId)).length === 0) {
    return toolEnvelope({ status: 'not_confirmed', reason: 'NO_CONFIRMED_SELECTION', discoveryId });
  }
  const accounts = (d.cursor.accounts ?? []) as FoundAccount[];
  const onCard = await card(ctx, discoveryId, accounts, true, callId);
  const shown = onCard > 0;
  const shortfall = shown ? undefined : await shortfallNotice(ctx);
  return toolEnvelope({ status: shown ? 'ok' : 'partial', reason: shown ? null : 'NOT_ENOUGH_CANDIDATES', discoveryId,
    candidateCard: shown ? { shown, selectable: onCard } : { shown }, ...(shown ? { nextStep: CARD_SHOWN_NEXT_STEP } : {}),
    ...(shortfall ? { shortfall } : {}) });
}
