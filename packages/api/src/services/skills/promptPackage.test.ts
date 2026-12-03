/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { parseSkillEntry } from './format';
import { prepareModuleSkill, type ModuleSkillInput } from './modulePublication';
import {
  PROMPT_SKILL_MAX_BYTES, PromptSkillError, buildPromptSkillPackage, promptSkillDirectoryName, promptSkillProblemText,
  readPromptSkillPackage,
} from './promptPackage';

const MODULE = '0e26a63b-7223-4ea4-aafc-2a3190c78761';
const directoryName = promptSkillDirectoryName(MODULE);
const PROMPT = '你是小红书标题助手。\n\n规则：\n- 每次给 5 个标题\n---\n- 不超过 20 个字 "引号" #井号: 冒号';
const text = (base64: string) => Buffer.from(base64, 'base64').toString('utf8');
const problem = (run: () => unknown) => { try { run(); } catch (error) { return (error as PromptSkillError).problem; } return null; };

describe('a Skill made from one prompt', () => {
  it('names the package after the whole module id: the same on every version, never shared by two modules', () => {
    expect(directoryName).toBe('prompt-0e26a63b72234ea4aafc2a3190c78761');
    expect(promptSkillDirectoryName(MODULE.toUpperCase())).toBe(directoryName);
    expect(promptSkillDirectoryName('0e26a63b-7223-4ea4-aafc-2a3190c78762')).not.toBe(directoryName);
    expect(directoryName).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(directoryName.length).toBeLessThanOrEqual(64);
    expect(problem(() => promptSkillDirectoryName('not-an-id'))).toBe('MODULE_ID');
  });

  it('wraps the prompt, word for word, into one SKILL.md that the standard format check accepts', () => {
    const built = buildPromptSkillPackage({ directoryName, title: ' 标题助手 ', description: '帮你\n起 "标题": 快', prompt: PROMPT });
    expect(built).toMatchObject({ kind: 'document', directoryName, steps: [{ title: '标题助手', resources: ['SKILL.md'] }] });
    expect(built.files.map(file => file.path)).toEqual(['SKILL.md']);
    const source = text(built.files[0].base64);
    expect(source.endsWith(`\n${PROMPT}\n`)).toBe(true);
    const parsed = parseSkillEntry(source, directoryName);
    expect(parsed.report).toEqual({ standard: { valid: true, issues: [] }, compatibility: { supported: true, issues: [] } });
    expect(parsed.metadata).toEqual({ name: directoryName, description: '帮你 起 "标题": 快' });
    // Without a description the catalogue line is the module name.
    expect(parseSkillEntry(text(buildPromptSkillPackage({ directoryName, title: '标题助手', prompt: PROMPT }).files[0].base64),
      directoryName).metadata?.description).toBe('标题助手');
  });

  it('goes through the existing module publication unchanged', () => {
    const built = buildPromptSkillPackage({ directoryName, title: '标题助手', prompt: PROMPT });
    const input: ModuleSkillInput = {
      moduleId: MODULE, skillId: '11111111-1111-4111-8111-111111111111', revisionId: '22222222-2222-4222-8222-222222222222',
      requestId: '33333333-3333-4333-8333-333333333333', expectedUpdatedAt: null, expectedVersion: 0, resourcePlanReviewed: true,
      socialMediaRelated: false, ...built,
      module: { title: '标题助手', description: null, full_description: null, model_id: '44444444-4444-4444-8444-444444444444',
        platform: 'all', category: 'writing', icon: 'Wand2', image_url: null, badge_type: null, badge_text: null,
        credits_display: null, sort_order: 0, active: false, is_featured: false, features: null, examples: null,
        preparation_questions: null },
    } as ModuleSkillInput;
    const prepared = prepareModuleSkill(input);
    expect(prepared.descriptor.directoryName).toBe(directoryName);
    expect(prepared.files).toEqual(built.files);
    expect(prepared.workflow.steps).toHaveLength(1);
  });

  it('gives the prompt back for editing, and never shows an uploaded folder as a prompt', () => {
    const built = buildPromptSkillPackage({ directoryName, title: '标题助手', prompt: `  ${PROMPT}\r\n` });
    expect(readPromptSkillPackage(built.files)).toEqual({ prompt: PROMPT });
    const uploaded = Buffer.from(`---\nname: ${directoryName}\ndescription: x\n---\n\n正文`).toString('base64');
    expect(readPromptSkillPackage([{ path: 'SKILL.md', base64: uploaded }])).toBeNull();
    expect(readPromptSkillPackage([...built.files, { path: 'reference/a.md', base64: '' }])).toBeNull();
    expect(readPromptSkillPackage([{ path: 'SKILL.md', base64: '%%%' }])).toBeNull();
  });

  it('refuses an empty or over-long prompt with a sentence, and never cuts it', () => {
    expect(problem(() => buildPromptSkillPackage({ directoryName, title: '标题助手', prompt: ' \n ' }))).toBe('EMPTY');
    expect(problem(() => buildPromptSkillPackage({ directoryName, title: '标题\n助手', prompt: PROMPT }))).toBe('TITLE');
    expect(problem(() => buildPromptSkillPackage({ directoryName, title: '标题助手', prompt: '字'.repeat(PROMPT_SKILL_MAX_BYTES / 3 + 1) })))
      .toBe('TOO_LONG');
    expect(buildPromptSkillPackage({ directoryName, title: '标题助手', prompt: 'a'.repeat(PROMPT_SKILL_MAX_BYTES - 500) }).files).toHaveLength(1);
    expect(promptSkillProblemText('TOO_LONG')).toContain('不会自动截断');
  });
});
