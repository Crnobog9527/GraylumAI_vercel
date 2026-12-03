/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// What the 功能模块 page says about the Skill behind a module, and what may be done to it. Pure, so it is tested without a page.
import type { AdminSkill } from '@repo/api';
import type { FeatureModule } from './promptsShared';

export type ModuleSkill = Pick<AdminSkill, 'id' | 'skill_key' | 'status' | 'published_version' | 'published_content_hash'>;

const STATUS_LABELS: Record<ModuleSkill['status'], string> = { draft: '未发布', published: '已发布', archived: '已归档' };

/**
 * One line for the table: the published version and whether it can run. A Skill's own key is an internal id
 * ("module-" and a UUID), so it is never used as a name here.
 */
export function moduleSkillSummary(module: Pick<FeatureModule, 'skill_id'>, skills: ReadonlyMap<string, ModuleSkill>) {
  if (!module.skill_id) return { kind: 'prompt' as const, label: '还没有 Skill', detail: '点这里绑定一个已发布的 Skill', runnable: false };
  const skill = skills.get(module.skill_id);
  if (!skill) return { kind: 'skill' as const, label: 'Skill', detail: '版本信息没有读到', runnable: true };
  return {
    kind: 'skill' as const,
    label: skill.published_version > 0 ? `Skill · 第 ${skill.published_version} 版` : 'Skill · 还没有发布过',
    detail: STATUS_LABELS[skill.status],
    runnable: skill.status === 'published',
  };
}

/** How a Skill is called in sentences and choices: by the modules that use it, since its key means nothing to a person. */
export function skillDisplayName(skillId: string, modules: ReadonlyArray<Pick<FeatureModule, 'skill_id' | 'title'>>) {
  const titles = modules.filter(module => module.skill_id === skillId).map(module => `「${module.title}」`);
  return titles.length ? `${titles.join('、')}的 Skill` : '没有模块在用的 Skill';
}

/** Every module that stops working when this Skill is archived. */
export const modulesUsingSkill = <T extends Pick<FeatureModule, 'skill_id' | 'title'>>(skillId: string, modules: readonly T[]) =>
  modules.filter(module => module.skill_id === skillId);

/** Skills a module may be switched to: published ones other than its own. */
export const bindableSkills = (module: Pick<FeatureModule, 'skill_id'>, skills: readonly ModuleSkill[]) =>
  skills.filter(skill => skill.status === 'published' && skill.id !== module.skill_id);

/** The server only rebinds a module that is off the shelf, so nobody is mid-conversation on the old Skill. */
export const canRebind = (module: Pick<FeatureModule, 'active'>) => !module.active;
