/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { mapBounded } from '../../lib/mapBounded';
import { databaseSkillSource, readSkillBundles, requestAuthentication, type BundleItem, type UserVisibleModule } from './databaseSource';
import { discoverSkills, type SkillSource } from './loader';
import { freeChatExcluded } from './stepGuide';
import { asRequiredLevel, lockedForTier, type RequiredMemberLevel } from './memberOnly';

/*
 * The Skills the composer offers (runtime.choices): one entry per runnable revision of each visible module.
 * The checked menu read returns the descriptor, SKILL.md and optional workflow.yaml together. The procedure used to do that one
 * module after another, and each read asked the sign-in service who the caller is: 2N identity checks and 2N package reads
 * in a row for N modules (up to 64). Here the request asks once who the caller is, and a few modules are read at a time.
 * What is listed, and in which order, is unchanged; a module whose package cannot be read is still just left out.
 */
export type ChoiceModule = { id: string; skill_id: string | null; title: string; model_id: string | null; required_member_level: unknown };
export type ChoiceSkill = { moduleId: string; revisionId: string; name: string; requiredMemberLevel: RequiredMemberLevel | null; locked: boolean };

/** Modules read at the same time: enough to cut the wait, few enough to leave the request pool (8) to other requests. */
export const CHOICE_MODULES_AT_ONCE = 3;

export async function listChoiceSkills(input: {
  userClient: SupabaseClient; privateClient: SupabaseClient | null;
  /** This request's user-scoped (RLS) read of visible modules; never a service-role row (AC-0c). */
  visible: readonly UserVisibleModule[];
  modules: readonly ChoiceModule[];
  /** The host can run this module at all (its model is among the call policies). */
  runnable: (module: ChoiceModule) => boolean;
  /** The module's Skills are listed on this host (the real host, a work conversation, or the local fixture model). */
  listed: (module: ChoiceModule) => boolean;
  /** A work conversation keeps the method revision it came from. */
  pin?: { moduleId: string; revisionId: string } | null;
  tier: Parameters<typeof lockedForTier>[0] | Promise<Parameters<typeof lockedForTier>[0]>;
  /** Test seams; the defaults are the database source and the loader. */
  sourceFor?: (options: Parameters<typeof databaseSkillSource>[0]) => SkillSource;
  discover?: typeof discoverSkills;
  excluded?: typeof freeChatExcluded;
  readBundles?: typeof readSkillBundles;
}): Promise<ChoiceSkill[]> {
  const sourceFor = input.sourceFor ?? databaseSkillSource, discover = input.discover ?? discoverSkills;
  const excluded = input.excluded ?? freeChatExcluded;
  // One identity check for the whole request, shared by every module's source.
  const authentication = requestAuthentication(input.userClient);
  // A module that would not be listed is not read at all: the answer is the same without the round trip.
  const read = (module: ChoiceModule) => Boolean(module.skill_id && input.runnable(module) && input.listed(module));
  const revisionOf = (module: ChoiceModule) => input.pin && module.id === input.pin.moduleId ? input.pin.revisionId : undefined;
  // DB-PERF step 2: every listed module's package in one database call (each still fully checked there), not one call each.
  const items: BundleItem[] = [], position = new Map<string, number>();
  for (const module of input.modules) {
    const row = input.visible.find(item => item.id === module.id);
    if (!row || !read(module) || position.has(module.id)) continue;
    const revisionId = revisionOf(module);
    position.set(module.id, items.push({ module: row, skillId: module.skill_id!, ...(revisionId ? { revisionId } : {}) }) - 1);
  }
  const bundles = items.length > 1
    ? (input.readBundles ?? readSkillBundles)({ userClient: input.userClient, privateClient: input.privateClient, authentication, bundle: 'menu', items })
    : undefined;
  const candidates = mapBounded(input.modules, CHOICE_MODULES_AT_ONCE, async (module): Promise<Omit<ChoiceSkill, 'locked'>[]> => {
    if (!read(module)) return [];
    try {
      const userVisibleModule = input.visible.find(item => item.id === module.id);
      const at = position.get(module.id), revisionId = revisionOf(module);
      const source = sourceFor({ userClient: input.userClient, privateClient: input.privateClient, moduleId: module.id,
        skillId: module.skill_id!, bundle: 'menu', userVisibleModule, authentication,
        ...(bundles && at !== undefined ? { prefetched: bundles.then(all => all?.[at]) } : {}),
        ...(revisionId ? { revisionId } : {}) });
      const descriptors = await source.list();
      const found = await discover(source);
      const requiredMemberLevel = asRequiredLevel(module.required_member_level);
      const pinned = Boolean(input.pin && module.id === input.pin.moduleId);
      const listed: Omit<ChoiceSkill, 'locked'>[] = [];
      for (const skill of found) {
        const descriptor = descriptors.find(item => item.revisionId === skill.public.revisionId);
        if (!descriptor) continue;
        // A package with tasks is a workflow, not something to pick in the composer. The positioning workflow is free chat's too
        // (freeChatExcluded, the catalog's own rule): a message sent with it would be refused. A work conversation keeps its own method.
        if (pinned ? Object.keys(descriptor.tasks).length > 0 : await excluded(source, descriptor)) continue;
        listed.push({ moduleId: module.id, revisionId: skill.public.revisionId, name: module.title, requiredMemberLevel });
      }
      return listed;
    } catch { return []; /* unavailable packages are not advertised as runnable */ }
  });
  const [perModule, tier] = await Promise.all([candidates, input.tier]);
  return perModule.flat().map(skill => ({ ...skill, locked: lockedForTier(tier, skill.requiredMemberLevel) }));
}
