/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { bindableSkills, canRebind, modulesUsingSkill, moduleSkillSummary, type ModuleSkill } from './moduleSkillView';

const skill = (over: Partial<ModuleSkill>): ModuleSkill => ({ id: 's1', skill_key: 'positioning', status: 'published',
  published_version: 18, published_content_hash: 'a'.repeat(64), ...over });
const skills = [skill({}), skill({ id: 's2', skill_key: 'old-one', status: 'archived', published_version: 3 }),
  skill({ id: 's3', skill_key: 'never', status: 'draft', published_version: 0 })];
const byId = new Map(skills.map(item => [item.id, item]));

describe('the Skill behind a module', () => {
  it('names the Skill, its published version and whether it can run', () => {
    expect(moduleSkillSummary({ skill_id: null }, byId)).toMatchObject({ kind: 'prompt', label: '提示词对话', runnable: true });
    expect(moduleSkillSummary({ skill_id: 's1' }, byId)).toEqual({ kind: 'skill', label: 'positioning', detail: '第 18 版 · 已发布', runnable: true });
    expect(moduleSkillSummary({ skill_id: 's2' }, byId)).toMatchObject({ label: 'old-one', detail: '第 3 版 · 已归档', runnable: false });
    expect(moduleSkillSummary({ skill_id: 's3' }, byId)).toMatchObject({ detail: '还没有发布过 · 未发布', runnable: false });
    // A Skill outside the page that was read is not guessed at.
    expect(moduleSkillSummary({ skill_id: 'elsewhere' }, byId)).toMatchObject({ label: 'Skill', detail: '版本信息没有读到' });
  });

  it('lists every module an archive stops, and only published other Skills as a new binding', () => {
    const modules = [{ skill_id: 's1', title: '定位' }, { skill_id: 's1', title: '定位（旧入口）' }, { skill_id: 's2', title: '别的' },
      { skill_id: null, title: '提示词' }];
    expect(modulesUsingSkill('s1', modules).map(module => module.title)).toEqual(['定位', '定位（旧入口）']);
    expect(bindableSkills({ skill_id: 's2' }, skills).map(item => item.id)).toEqual(['s1']);
    expect(bindableSkills({ skill_id: 's1' }, skills)).toEqual([]);
  });

  it('rebinds only a module that is off the shelf', () => {
    expect(canRebind({ active: false })).toBe(true);
    expect(canRebind({ active: true })).toBe(false);
  });
});
