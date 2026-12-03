/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import {
  bindableSkills, canRebind, modulesUsingSkill, moduleSkillSummary, skillDisplayName, type ModuleSkill,
} from './moduleSkillView';

const skill = (over: Partial<ModuleSkill>): ModuleSkill => ({ id: 's1', skill_key: 'positioning', status: 'published',
  published_version: 18, published_content_hash: 'a'.repeat(64), published_at: '2026-11-01T00:00:00Z', ...over });
const skills = [skill({}), skill({ id: 's2', skill_key: 'old-one', status: 'archived', published_version: 3 }),
  skill({ id: 's3', skill_key: 'never', status: 'draft', published_version: 0 })];
const byId = new Map(skills.map(item => [item.id, item]));

describe('the Skill behind a module', () => {
  it('shows the published version and whether it can run, never the internal key', () => {
    expect(moduleSkillSummary({ skill_id: null }, byId)).toMatchObject({ kind: 'prompt', label: '还没有 Skill', runnable: false });
    expect(moduleSkillSummary({ skill_id: 's1' }, byId)).toEqual({ kind: 'skill', label: 'Skill · 第 18 版', detail: '已发布', runnable: true });
    expect(moduleSkillSummary({ skill_id: 's2' }, byId)).toMatchObject({ label: 'Skill · 第 3 版', detail: '已归档', runnable: false });
    expect(moduleSkillSummary({ skill_id: 's3' }, byId)).toMatchObject({ label: 'Skill · 还没有发布过', detail: '未发布', runnable: false });
    // A Skill outside the page that was read is not guessed at.
    expect(moduleSkillSummary({ skill_id: 'elsewhere' }, byId)).toMatchObject({ label: 'Skill', detail: '版本信息没有读到' });
  });

  it('calls a Skill by the modules that use it, and tells two unused Skills apart', () => {
    const modules = [{ skill_id: 's1', title: '定位' }, { skill_id: 's1', title: '定位旧入口' }, { skill_id: null, title: '别的' }];
    expect(skillDisplayName({ id: 's1', published_at: null }, modules)).toBe('「定位」、「定位旧入口」的 Skill');
    const day = new Date('2026-11-01T00:00:00Z').toLocaleDateString('zh-CN');
    const first = skillDisplayName({ id: 'aaaaaaaa-1111-4111-8111-111111111111', published_at: '2026-11-01T00:00:00Z' }, modules);
    const second = skillDisplayName({ id: 'bbbbbbbb-1111-4111-8111-111111111111', published_at: '2026-11-01T00:00:00Z' }, modules);
    expect(first).toBe(`没有模块在用的 Skill（编号 aaaaaaaa，${day} 发布）`);
    expect(second).not.toBe(first);
    expect(skillDisplayName({ id: 'cccccccc-1', published_at: null }, modules)).toBe('没有模块在用的 Skill（编号 cccccccc）');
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
