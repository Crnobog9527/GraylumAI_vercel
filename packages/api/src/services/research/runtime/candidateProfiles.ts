/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';
import { swallow } from '../../../lib/swallow';
import { channelProfile } from '../../../shared/channelProfile';
import { researchCards } from './userApi';
import { stableResearchId } from './toolContext';

const identity = z.object({ platform: z.string(), account: z.string(), evidenceRef: z.string() });
const found = identity.extend({ metrics: z.object({ followers: z.object({ value: z.number().finite().nonnegative().nullable() }) }).optional(),
  avatarUrl: z.string().optional(), bio: z.string().optional() });

/** Join only within the card's discovery. Nothing from the cursor becomes a selectable option or a confirmation. */
export function displayOptions<T extends Record<string, unknown>>(options: T[], accounts: unknown) {
  if (!Array.isArray(accounts)) return options;
  const rows = accounts.flatMap(raw => {
    const item = found.safeParse(raw);
    return item.success ? [item.data] : [];
  });
  return options.map(option => {
    const row = rows.find(a => a.platform === option.platform && a.account === option.account && a.evidenceRef === option.evidenceRef);
    if (!row) return option;
    const followers = row.metrics?.followers.value;
    return { ...option, ...channelProfile(row), ...(followers != null ? { followers } : {}) };
  });
}

/** Use the same ids as turnResearchStore.discoveryStart. Both RPCs check session ownership.
 * The database role has no direct table access. Read one cursor per first card, never per channel.
 */
export async function cardsWithProfiles(db: NonNullable<Parameters<typeof researchCards>[0]>, actor: string, session: string) {
  const cards = await researchCards(db, actor, session);
  const candidates = cards.items.filter(c => c.kind === 'candidates');
  if (!candidates.length) return cards;
  const cardIds = new Set(candidates.map(c => c.cardId));
  const rounds = new Map<string, unknown[]>();
  const read = async (round: string, first: string) => {
    const result = await db.rpc('research_runtime_read', { a: actor, s: session, e: null, p_kind: 'discovery', p_id: round });
    if (result.error) throw result.error;
    const row = z.object({ discoveryId: z.literal(round), cursor: z.object({ accounts: z.array(z.unknown()) }) }).safeParse(result.data);
    if (row.success) rounds.set(first, row.data.cursor.accounts);
  };
  const requests = cards.items.flatMap(c => {
    if (c.kind !== 'keywords' || !c.confirmationId) return [];
    const round = stableResearchId(session, c.confirmationId);
    const first = stableResearchId(round, 'first-card');
    return cardIds.has(first) ? [{ first, round }] : [];
  });
  for (let i = 0; i < requests.length; i += 3) {
    await Promise.all(requests.slice(i, i + 3).map(({ first, round }) =>
      swallow('research_card_profiles_unavailable', read(round, first), undefined, { category: 'api' })));
  }
  return { items: cards.items.map(c => {
    if (c.kind === 'keywords') return c;
    // Follow-ups have no discovery id in the cards RPC. Only use an unambiguous full set of matching evidence refs.
    const matches = rounds.has(c.cardId) ? [rounds.get(c.cardId)] : [...rounds.values()].filter(rows =>
      c.options.every(o => rows.some(r => {
        const entry = identity.safeParse(r);
        return entry.success && entry.data.platform === o.platform && entry.data.account === o.account && entry.data.evidenceRef === o.evidenceRef;
      })));
    return matches.length === 1 ? { ...c, options: displayOptions(c.options, matches[0]) } : c;
  }) };
}
