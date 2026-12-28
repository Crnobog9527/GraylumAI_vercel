/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { canonicalAccount, type CanonicalAccount } from '../research/tools/accountLinks';
import type { SocialPlatform } from '../research/vendors/types';
import { discoverSkillCatalog, entryContentSource, moduleRequiredLevel, moduleUsesVoice, pinnedCatalogEntry } from './skills/skillCatalog';
import { admitCatalogVoice, readVoiceExamples } from './admission/voiceCatalog';
import { swallow } from '../../lib/swallow';
import { readOwnDataTier } from '../membershipEntitlements';
import { loadChatHandbooks } from '../publishMonitor/coach/handbooks';
import { COACH_SWITCH, REVIEW_SWITCH } from '../publishMonitor/reviewSettings';
import { rowFor } from './settings/settingsRows';
import { admitOwnPosts } from './agent/workspacePosts';
import { databaseSkillSource, requestAuthentication, userVisibleModules } from '../skills/databaseSource';
import type { SkillSource } from '../skills/loader';
import type { ChatToolDeps } from './tools/chatTools';
import { FREE_RESULT_RESERVE_BYTES } from './tools/plan';
import { prepareSkills, withPinnedSkill } from './tools/skills';
import { memberCatalog } from './skills/coachGate';
import { readShotvivaRouteEnv } from '../../lib/envValidator';
import { loadShotvivaClient, readProfile } from '../connectors/shotviva/connect';
import { generateImage, listImageTemplates, type ImageOutcome } from '../connectors/shotviva/images';
import { sessionPhotos } from '../chatPhotos/photos';
import { photoGrantUrl } from '../chatPhotos/grant';
import type { ConversationPhoto } from './tools/imageTools';

/*
 * CORE-PATH-V2 V2-6: what POST /api/turn gives a free chat for its tools. All of it runs before turn_open: the Skill catalog with
 * each entry's load result (cached by package hash), the catalog voice and the accounts social_account may look up. The list holds
 * the social Skills too: whether this account may see them is known at turn_open, and chat.ts drops them there.
 */
/** `appOrigin`: this request's own origin (https://www.graylum.com, https://auth-staging.graylum.com), where Shotviva fetches a chat
 * photo from (its image allowlist is exact Graylum hosts). */
export function chatToolDeps(admin: SupabaseClient, user: () => SupabaseClient, appOrigin?: string): ChatToolDeps {
  // One plan read per request (this object is made for one request): the Skill list and the workspace both ask for it.
  let ownTier: ReturnType<typeof readOwnDataTier> | undefined;
  const tierOf = (actorId: string) => (ownTier ??= readOwnDataTier(admin, actorId));
  // INTEGRATION-SHOTVIVA: offered on every turn where the deployment names a Shotviva origin (a configuration fact, so the tool list
  // stays the same through a session); a missing partner key, a free member or an unlinked account trims them for the turn.
  const shotviva = readShotvivaRouteEnv().shotvivaBaseUrl;
  const shotvivaDeps = { admin, baseUrl: shotviva };
  return {
    library: true,
    // CONTENT-CONVERSATION-2 PR3b: free chats and topic windows can start their minutes from the chat.
    minutes: true,
    ...(shotviva ? { images: {
      async ready(actorId: string) {
        const [client, tier, profile] = await Promise.all([loadShotvivaClient(shotvivaDeps), tierOf(actorId), readProfile(admin, actorId)]);
        if (!client) return 'disabled' as const;
        if (!tier || (tier.level !== 'pro' && tier.level !== 'gold')) return 'not_entitled' as const;
        return profile.shotviva_account_id ? true as const : 'not_linked' as const;
      },
      calls: (actorId: string, sessionId: string, current?: { turnId: number; kept: Promise<readonly ConversationPhoto[]> | null }) => ({
        sessionId,
        listTemplates: () => listImageTemplates({ ...shotvivaDeps, profileId: actorId }),
        // Owner 2026-11-13: the conversation's chat photos, this message's once kept (they upload while the model answers).
        photos: async () => {
          const kept = current?.kept ? await current.kept : [];
          const listed = await sessionPhotos(admin, actorId, sessionId);
          const all = [...listed, ...kept.filter(photo => !listed.some(item => item.path === photo.path))]
            .sort((a, b) => a.turnId - b.turnId || a.index - b.index);
          return { photos: all, currentTurnId: current?.turnId ?? null };
        },
        generate: async (input: { idempotencyKey: string; templateId: string; copy: Record<string, string>; aspectRatio?: string;
          photoPath?: string }): Promise<ImageOutcome> => {
          // The photo goes to Shotviva as a Graylum address valid a few minutes (chatPhotos/grant.ts); one that cannot be signed
          // makes no image rather than one without the photo the user asked for.
          const image = input.photoPath && appOrigin
            ? await photoGrantUrl({ client: admin, appOrigin, profileId: actorId, sessionId, path: input.photoPath }) : null;
          if (input.photoPath && !image) return { status: 'failed', code: 'unavailable', topUpUrl: null, jobId: null, refunded: false };
          return generateImage({ ...shotvivaDeps, profileId: actorId, callId: input.idempotencyKey, templateId: input.templateId,
            copy: input.copy, ...(input.aspectRatio ? { aspectRatio: input.aspectRatio } : {}), ...(image ? { image } : {}) });
        } }),
    } } : {}),
    async skills(actorId, pin) {
      const client = user();
      // The request's reads shared by every Skill below: who the caller is (asked once) and which modules the caller can see
      // (read once, now, by this request; each source then takes its module's row from it instead of reading it again).
      const sources = new Map<string, SkillSource>();
      const request = { sources, visible: userVisibleModules(client, { limit: 65, orderById: true }), authentication: requestAuthentication(client) };
      const listing = discoverSkillCatalog(client, admin, { maxResultBytes: FREE_RESULT_RESERVE_BYTES, excludeSocial: false, actorId, request });
      const [listed, visible] = await Promise.all([listing, request.visible]);
      // A module the caller cannot see in that read gets no row, so its source checks for itself and is refused as before.
      const sourceOf = (entry: { moduleId: string; skillId: string; revisionId: string }) => {
        const key = JSON.stringify([entry.moduleId, entry.skillId, entry.revisionId]);
        const hit = sources.get(key);
        if (hit) return hit;
        const row = visible.error ? undefined : visible.data.find(module => module.id === entry.moduleId);
        const source = databaseSkillSource({ userClient: client, privateClient: admin, moduleId: entry.moduleId, skillId: entry.skillId,
          revisionId: entry.revisionId, bundle: 'chat', authentication: request.authentication, ...(row ? { userVisibleModule: row } : {}) });
        sources.set(key, source);
        return source;
      };
      // A work item's method is the revision it is bound to, in place of what the catalog lists for its module.
      const pinned = pin ? await pinnedCatalogEntry(sourceOf(pin), pin, FREE_RESULT_RESERVE_BYTES, await moduleUsesVoice(admin, pin.moduleId),
        await moduleRequiredLevel(admin, pin.moduleId)) : null;
      // After the pin is put in: a work item pinned to the coach Skill before a downgrade must not bring the member method back.
      const catalog = await memberCatalog(admin, actorId, pin ? withPinnedSkill(listed, pin, pinned) : listed, tierOf);
      const prepared = await prepareSkills(catalog, sourceOf, FREE_RESULT_RESERVE_BYTES);
      const pinnedListed = pinned !== null && catalog.some(entry => entry.revisionId === pinned.revisionId);
      const contentSource = pin && pinned && pinnedListed ? await entryContentSource(sourceOf(pin), pinned, FREE_RESULT_RESERVE_BYTES) : undefined;
      return { catalog, prepared, ...(contentSource ? { contentSource } : {}) };
    },
    async voice(actorId, catalog, examplesOn, sessionId) {
      const voice = await admitCatalogVoice(admin, actorId, catalog, examplesOn, sessionId);
      const source = voice?.examples;
      return voice && { text: voice.text, ...(voice.frozen.versionId ? { versionId: voice.frozen.versionId } : {}),
        // VOICE-2 PR-2: read only when the model loads one of these Skills (tools/skills.ts), never for a reply that writes nothing.
        ...(source ? { examples: { modules: source.modules,
          read: (message: string) => readVoiceExamples(admin, actorId, source, message, sessionId) } } : {}) };
    },
    // Before turn_open: the old path's full source check, and the own-data tier (read-only, so no lock on the profile). Free members
    // get window 0 and read the "members only" note; an unknown tier means no post reads this turn.
    async workspace(actorId, configuration) {
      const postsOn = await admitOwnPosts(admin, true, 'ordinary', [], configuration);
      const [sources, tier] = await Promise.all([admin.rpc('opc_workspace_sources', { p_actor_id: actorId }),
        postsOn ? swallow('turn_tools_posts_tier_unavailable', tierOf(actorId), null) : null]);
      if (sources.error) throw new Error('TURN_WORKSPACE_UNAVAILABLE');
      const on = async (key: string) => rowFor(await configuration, key).data?.value === true;
      const coach = await on(COACH_SWITCH);
      // Only for a member who can read the chat review at all; read here, before turn_open, never inside the turn.
      const handbooks = coach && tier && tier.ownDataWindowDays > 0 ? await loadChatHandbooks(admin, process.env) : undefined;
      return { sources: sources.data as string[], strategy: true, posts: !tier ? null : { windowDays: tier.ownDataWindowDays,
        benchmarks: tier.level === 'gold' && tier.allowBenchmarkMonitor, review: await on(REVIEW_SWITCH), coach, ...(handbooks ? { handbooks } : {}) } };
    },
    async benchmarkAccounts(actorId, sessionId) {
      const { data, error } = await admin.rpc('research_chat_benchmark_accounts', { a: actorId, s: sessionId, e: null });
      if (error) throw new Error('TURN_BENCHMARK_ACCOUNTS_UNAVAILABLE');
      return (Array.isArray(data) ? data as Array<{ platform?: unknown; account?: unknown }> : []).flatMap(item => {
        if (typeof item?.platform !== 'string' || typeof item.account !== 'string') return [];
        const account = canonicalAccount(item.platform as SocialPlatform, item.account);
        return account ? [{ platform: item.platform as SocialPlatform, account } satisfies CanonicalAccount] : [];
      });
    },
  };
}
