/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';
import type { Handbook } from '../../publishMonitor/coach/funnel';
import { dataSchema } from '../../publishMonitor/data';
import { historiesSchema, reviewFrom, reviewPosts, supplementSchema, type History } from '../../publishMonitor/reviewData';
import { fitReview, NO_ENTITLEMENT, OWN_POSTS_RESERVE, ownPostsResult, postResultBytes } from '../agent/workspacePosts';
import type { TurnClients } from '../db';
import { COACH_REVIEW_ENTRY, COACH_REVIEW_ID, readCoachReview } from './coachReview';
import { READ_SOURCE_GUIDE, type SourceRead } from './source';

/*
 * CORE-PATH-V2 V2-6 part B: read_source over the user's confirmed workspace and own post data. Which sources are still allowed, and
 * the own-data tier, were settled before turn_open (chatToolDeps.ts); here each call is one free read through the read client, by the
 * owner's key, over exactly that. The model picks an id or a window; it can never widen them: a window above the tier is refused here
 * and the database only reads versions in the list. Library queries pass through to the library reader.
 */
/** `coach`: the coach switch is on, so the index lists the chat review (block E); it shares the post reads and their room. */
export type PostsAccess = { windowDays: number; benchmarks: boolean; review: boolean; coach?: boolean;
  /** The coach Skill package's platform handbooks, read before turn_open (empty: no reference lines). */
  handbooks?: Map<string, Handbook> };
export type WorkspaceAccess = { sources: string[]; strategy: boolean; posts: PostsAccess | null };
export const NO_ACCESS: WorkspaceAccess = { sources: [], strategy: false, posts: null };
const MAX_POST_READS = 2;
const UNAVAILABLE = { text: JSON.stringify({ kind: 'unavailable' }) };
const READ_LIMIT = { text: JSON.stringify({ kind: 'unavailable', reason: 'read_limit', note: '本条回答的作品读取次数已用完' }) };
const NO_ROOM = { text: JSON.stringify({ kind: 'unavailable', reason: 'read_room', note: '本条回答放不下更多作品数据，请基于已读到的内容回答' }) };
const NO_ROOM_BYTES = postResultBytes(JSON.parse(NO_ROOM.text));
const NO_COACH_ENTITLEMENT = '运营复盘是 Pro/Gold 会员功能，这次先按定位和资料回答';
const WORKSPACE_ID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|strategy_report:[0-9a-f-]{36})$/;

export const sourceDescription = (library: boolean) => 'Read owned business context only when relevant. Omit query to list '
  + 'positioning/account/topic metadata; pass an exact returned id to read that source. Read-only; no internet access.'
  + (library ? READ_SOURCE_GUIDE : '');

const postsResult = z.object({ kind: z.literal('posts'), data: dataSchema,
  brands: z.record(z.string().uuid(), z.object({ businessId: z.string().uuid().nullable(), name: z.string().nullable() })).default({}),
  review: supplementSchema.omit({ histories: true }).extend({ histories: historiesSchema, benchmarkHistories: historiesSchema }).optional() });

async function readPosts(read: TurnClients['read'], actorId: string, sessionId: string, posts: PostsAccess, windowDays: number): Promise<SourceRead> {
  const { data, error } = await read.rpc('posts_turn_read', { p_actor_id: actorId, p_session_id: sessionId, p_window_days: windowDays,
    p_review: posts.review, p_benchmarks: posts.benchmarks });
  if (error) throw new Error('TURN_SOURCE_UNAVAILABLE');
  if ((data as { kind?: string } | null)?.kind !== 'posts') return { text: JSON.stringify(data) };
  const parsed = postsResult.parse(data), now = Date.now();
  // The old strict data contract stays intact. Resolve the trusted connection map before any numeric projections.
  const brand = (connectionId: string) => {
    const entry = parsed.brands[connectionId];
    if (!entry) throw new Error('TURN_SOURCE_UNAVAILABLE');
    return entry.businessId;
  };
  const brandNames = Object.fromEntries(Object.values(parsed.brands).flatMap(b => b.businessId && b.name ? [[b.businessId, b.name]] : []));
  const owned = { ...parsed.data, brandNames, posts: parsed.data.posts.map(p => ({ ...p, businessId: brand(p.connectionId) })) };
  const result = ownPostsResult(owned, now);
  if (!parsed.review || result.kind !== 'my_posts') return { text: JSON.stringify(result) };
  const covered = { ...owned, posts: reviewPosts(owned, windowDays, now) };
  const histories = new Map<string, History>(parsed.review.histories.map(h => [h.postId, h.snapshots]));
  const review = reviewFrom(covered, histories, { ...parsed.review, histories: parsed.review.benchmarkHistories,
    posts: parsed.review.posts.map(p => ({ ...p, businessId: brand(p.connectionId) })),
    followers: parsed.review.followers.map(f => ({ ...f, businessId: brand(f.connectionId) })) }, now);
  return { text: JSON.stringify(fitReview(owned, result, review, now)) };
}

export function workspaceTurnReader(read: TurnClients['read'], actorId: string, sessionId: string, access: WorkspaceAccess,
  library?: (query: string) => Promise<SourceRead>) {
  const windows = !access.posts ? [] : [14, 30, 90].filter(days => days === 14 || days <= access.posts!.windowDays);
  let postReads = 0, strategyReads = 0, postBytes = 0;
  // The post reads of one answer (my_posts and the chat review) share the one room planTurnTools kept (OWN_POSTS_RESERVE), counted
  // at the size the result travels in: a read that would pass it answers a short note instead, so the next request always fits.
  const fitRoom = (read: SourceRead): SourceRead => {
    const bytes = postResultBytes(JSON.parse(read.text));
    if (postBytes + bytes > OWN_POSTS_RESERVE - NO_ROOM_BYTES) return NO_ROOM;
    postBytes += bytes;
    return read;
  };
  const workspace = async (query: string) => {
    const { data, error } = await read.rpc('workspace_turn_read', { p_actor_id: actorId, p_session_id: sessionId, p_query: query,
      p_allowed: access.sources });
    if (error) throw new Error('TURN_SOURCE_UNAVAILABLE');
    return data as { kind?: string; entries?: unknown[] };
  };
  return async (raw: string): Promise<SourceRead> => {
    const query = raw.trim();
    if (query === '') {
      const index = await workspace('');
      return { text: JSON.stringify(index.kind !== 'workspace_index' ? index : { ...index, entries: [...index.entries ?? [],
        ...windows.map(days => ({ id: `my_posts:${days}`, kind: 'my_posts', name: `我的作品 · ${days} 天`, windowDays: days,
          use: 'Saved own post metrics, free to read. Default 14 days. At most two reads per answer.' })),
        ...(access.posts?.coach ? [COACH_REVIEW_ENTRY] : [])] }) };
    }
    const posts = /^my_posts(?::(14|30|90))?$/.exec(query);
    if (posts) {
      const days = Number(posts[1] ?? 14);
      if (!access.posts || !windows.includes(days)) return UNAVAILABLE;
      if (++postReads > MAX_POST_READS) return READ_LIMIT;
      if (access.posts.windowDays <= 0) return { text: JSON.stringify({ kind: 'my_posts', status: 'no_entitlement', note: NO_ENTITLEMENT, window_days: 14 }) };
      return fitRoom(await readPosts(read, actorId, sessionId, access.posts, days));
    }
    const coach = COACH_REVIEW_ID.exec(query);
    if (coach) {
      if (!access.posts?.coach) return UNAVAILABLE;
      if (++postReads > MAX_POST_READS) return READ_LIMIT;
      if (access.posts.windowDays <= 0) return { text: JSON.stringify({ kind: 'coach_review', status: 'no_entitlement', note: NO_COACH_ENTITLEMENT }) };
      return fitRoom(await readCoachReview(read, actorId, sessionId, coach[1] ?? null, access.posts.handbooks));
    }
    if (WORKSPACE_ID.test(query)) {
      // Room was kept for one strategy result (up to 52000 bytes), whatever the read limit is.
      if (query.startsWith('strategy_report:') && (!access.strategy || ++strategyReads > 1)) return UNAVAILABLE;
      return { text: JSON.stringify(await workspace(query)) };
    }
    return library ? library(query) : UNAVAILABLE;
  };
}
