/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// What the 功能模块 page says about the Skill behind a module, and what may be done to it. Pure, so it is tested without a page.
import type { AdminSkill } from '@repo/api';
import type { FeatureModule } from './promptsShared';

export type ModuleSkill = Pick<AdminSkill, 'id' | 'skill_key' | 'status' | 'published_version' | 'published_content_hash'>;

const STATUS_LABELS: Record<ModuleSkill['status'], string> = { draft: '未发布', published: '已发布', archived: '已归档' };

/** One line for the table: which Skill, which published version, and whether it can run. */
export function moduleSkillSummary(module: Pick<FeatureModule, 'skill_id'>, skills: ReadonlyMap<string, ModuleSkill>) {
  if (!module.skill_id) return { kind: 'prompt' as const, label: '提示词对话', detail: '', runnable: true };
  const skill = skills.get(module.skill_id);
  if (!skill) return { kind: 'skill' as const, label: 'Skill', detail: '版本信息没有读到', runnable: true };
  return {
    kind: 'skill' as const,
    label: skill.skill_key,
    detail: `${skill.published_version > 0 ? `第 ${skill.published_version} 版` : '还没有发布过'} · ${STATUS_LABELS[skill.status]}`,
    runnable: skill.status === 'published',
  };
}

/** Every module that stops working when this Skill is archived. */
export const modulesUsingSkill = <T extends Pick<FeatureModule, 'skill_id' | 'title'>>(skillId: string, modules: readonly T[]) =>
  modules.filter(module => module.skill_id === skillId);

/** Skills a module may be switched to: published ones other than its own. */
export const bindableSkills = (module: Pick<FeatureModule, 'skill_id'>, skills: readonly ModuleSkill[]) =>
  skills.filter(skill => skill.status === 'published' && skill.id !== module.skill_id);

/** The server only rebinds a module that is off the shelf, so nobody is mid-conversation on the old Skill. */
export const canRebind = (module: Pick<FeatureModule, 'active'>) => !module.active;
