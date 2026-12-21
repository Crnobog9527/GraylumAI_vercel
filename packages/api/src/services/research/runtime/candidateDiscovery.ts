/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';
import { swallow } from '../../../lib/swallow';
import { channelProfile } from '../../../shared/channelProfile';
import { canonicalAccount } from '../tools/accountLinks';
import { SOCIAL_PLATFORMS, type SocialPlatform } from '../vendors/types';
import { discoveryCap } from './discoveryLayers';
import type { CachedProfile } from './profileCache';
import type { DiscoveryRecord } from './store';
import { displayOptions } from './candidateProfiles';
import { executeResearchCall, socialRequest, stableResearchId, type ResearchToolContext, type ToolAllowance } from './toolContext';

type Fields = Record<string, unknown>;
export type RoundEvidence = (id: string) => (Fields | null)[];
const source = z.object({ call: z.object({ platform: z.enum(SOCIAL_PLATFORMS), dataKind: z.string(), query: z.string() }),
  items: z.array(z.object({ fields: z.record(z.string(), z.unknown()) })) });
const cached = z.object({ key: z.string(), profile: z.object({ fields: z.record(z.string(), z.unknown()) }) });

/** Use search and screening answers from this discovery, including slots served by the 24-hour cache. */
function collected(evidence: (Fields | null)[], cachedProfiles: unknown) {
  const profiles = new Map<string, ReturnType<typeof channelProfile>>();
  const add = (platform: SocialPlatform, kind: string, query: string, fields: Fields) => {
    const id = kind === 'account_profile' ? query : kind === 'account_search' ? fields.id : fields.authorId;
    if (typeof id !== 'string') return;
    const account = canonicalAccount(platform, id);
    if (!account || (platform === 'youtube' && kind === 'account_profile' && fields.id !== account)) return;
    const key = platform + ':' + account;
    profiles.set(key, { ...profiles.get(key), ...channelProfile(fields) });
  };
  for (const item of evidence) {
    const result = source.safeParse(item);
    if (!result.success) continue;
    const { call, items } = result.data;
    for (const { fields } of items) add(call.platform, call.dataKind, call.query, fields);
  }
  if (Array.isArray(cachedProfiles)) for (const raw of cachedProfiles) {
    const hit = cached.safeParse(raw);
    if (!hit.success) continue;
    const [platform, kind, account] = hit.data.key.split('\n');
    const p = z.enum(SOCIAL_PLATFORMS).safeParse(platform);
    if (p.success && kind && account) add(p.data, kind, account, hit.data.profile.fields);
  }
  return profiles;
}

// Postgres jsonb::text inserts spaces after separators. Count even those inside strings to stay below 0263's 64 KiB.
function bytes(cursor: Fields) {
  return Buffer.byteLength(JSON.stringify(cursor).replace(/[:,]/g, '$& '));
}

type Allowance = { budget: ToolAllowance; args: Fields };

/** Only YouTube uses a video detail instead of the profile to screen a channel. Other active platforms
 * have already requested the account profile and must not be charged twice for the same lookup.
 */
async function supplement(ctx: ResearchToolContext, d: DiscoveryRecord, targets: Map<string, Fields>,
  paid: Allowance, room: (size: number) => boolean) {
  if (!targets.size || !d.platforms.includes('youtube')) return;
  const hits = ctx.profileCache ? await swallow('research_profile_cache_read_failed',
    ctx.profileCache.read('youtube', 'account_profile', [...targets.keys()]), null, { category: 'api' }) : null;
  let left = discoveryCap('youtube', d.platforms.length) - Number(d.cursor.attempted);
  const missing = new Map<string, Fields>();
  for (const [account, row] of targets) {
    const op = stableResearchId(d.discoveryId, 'channel-profile', account);
    const prior = await ctx.store.readOperation(op);
    if (prior) left--;
    const saved = source.safeParse(prior?.result);
    const fields = saved.success ? saved.data.items[0]?.fields : hits?.get(account)?.profile.fields;
    if (fields?.id === account) {
      const data = channelProfile(fields);
      if (room(bytes(data) + 4)) Object.assign(row, data);
      // A fresh profile can legitimately have no description. Repeating that call would bill for the same answer.
      continue;
    }
    if (!prior) missing.set(account, row);
  }
  const writes: Array<{ account: string } & CachedProfile> = [];
  for (const [account, row] of missing) {
    if (!(left > 0) || paid.budget.left <= 0 || !room(4096) || ctx.lookupTime?.() === false) break;
    const request = socialRequest(ctx, 'youtube', 'account_posts', { account });
    if (request?.vendor !== 'tikhub' || !ctx.subcall.policies.some(p => p.model === 'tikhub:' + request.route && p.provider === 'tikhub')) break;
    request.call.missingChannelFields = { avatar: !row.avatarUrl, bio: !row.bio };
    left--;
    const op = stableResearchId(d.discoveryId, 'channel-profile', account);
    const result = await executeResearchCall(ctx, paid.budget, request, op, 'benchmark_discover', paid.args, d.discoveryId);
    if (!result.sent || !['ok', 'partial'].includes(result.result.outcome)) break;
    const profile = result.result.items[0];
    if (!profile || profile.fields.id !== account) break;
    const data = channelProfile(profile.fields);
    if (room(bytes(data) + 4)) Object.assign(row, data);
    writes.push({ account, profile, fetchedAt: result.result.fetchedAt });
  }
  if (ctx.profileCache && writes.length) await swallow('research_profile_cache_write_failed',
    ctx.profileCache.write('youtube', 'account_profile', writes), undefined, { category: 'api' });
}

/** A new card may use remaining discovery allowance. Opening a card or asking for more candidates never pays. */
export function candidateContext(ctx: ResearchToolContext, evidence?: RoundEvidence, paid?: Allowance): ResearchToolContext {
  if (!evidence) return ctx;
  return { ...ctx, store: { ...ctx.store, async createCard(id, payload) {
    if (payload.kind !== 'candidates' || !payload.discoveryId) return ctx.store.createCard(id, payload);
    const d = await ctx.store.discoveryRead(payload.discoveryId);
    if (!d || d.state !== 'completed' || !Array.isArray(d.cursor.accounts)) return ctx.store.createCard(id, payload);
    // The discovery is already completed. Its basic card must be in the turn journal even if a paid
    // batch cannot open. Propagate the billing stop after saving all the fields obtained so far.
    const card = await ctx.store.createCard(id, payload);
    const rows = (d.cursor.accounts as Fields[]).map(a => ({ ...a }));
    if (paid && !payload.followUp) {
      const profiles = collected(evidence(d.discoveryId), d.cursor.cachedProfiles);
      const cursor = { ...d.cursor, accounts: rows };
      const room = (n: number) => bytes(cursor) + n <= 65536;
      const targets = new Map<string, Fields>();
      const selected = new Set<Fields>();
      const attach = (row: Fields) => {
        const data = profiles.get(row.platform + ':' + String(row.account));
        if (data && (data.bio || data.avatarUrl) && room(bytes(data) + 4)) Object.assign(row, data);
      };
      for (const option of payload.options) {
        const row = rows.find(a => a.platform === option.platform && a.account === option.account && a.evidenceRef === option.evidenceRef);
        if (!row) continue;
        selected.add(row);
        attach(row);
        if (row.platform === 'youtube' && typeof row.account === 'string' && canonicalAccount('youtube', row.account) === row.account
          && (!row.avatarUrl || !row.bio)) targets.set(row.account, row);
      }
      try {
        await supplement(ctx, d, targets, paid, room);
      } finally {
        // Preserve already collected profiles for free follow-up cards in the remaining space.
        for (const row of rows) if (!selected.has(row)) attach(row);
        if (room(0)) await ctx.store.discoverySave(d.discoveryId, cursor, 'completed');
      }
    }
    return { ...card, options: displayOptions(card.options, rows) };
  } } };
}
