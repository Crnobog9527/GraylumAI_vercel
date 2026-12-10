/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { parseSkillEntry } from './format';
import { prepareModuleSkill, type ModuleSkillInput } from './modulePublication';
import { FREE_RESULT_RESERVE_BYTES } from '../turn/tools/plan';
import { loadSkillResult, serializedResultBytes } from '../turn/skills/skillCatalog';
import {
  PROMPT_SKILL_LOAD_BYTES, PROMPT_SKILL_RESULT_OVERHEAD_BYTES, PromptSkillError, buildPromptSkillPackage, promptSkillDirectoryName,
  promptSkillLoadBytes, promptSkillProblemText, readPromptSkillPackage,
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

  it('refuses an empty prompt and a broken name with a sentence', () => {
    expect(problem(() => buildPromptSkillPackage({ directoryName, title: '标题助手', prompt: ' \n ' }))).toBe('EMPTY');
    expect(problem(() => buildPromptSkillPackage({ directoryName, title: '标题\n助手', prompt: PROMPT }))).toBe('TITLE');
  });

  it('accepts only a prompt a conversation can load: the limit is the chat runtime limit, measured the way the runtime measures', () => {
    expect(PROMPT_SKILL_LOAD_BYTES).toBe(FREE_RESULT_RESERVE_BYTES);
    // The longest prompts that pass, in Chinese and in text full of characters that are escaped twice.
    for (const unit of ['字', 'a', '"', '\\']) {
      let low = 1, high = 30_000;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (problem(() => buildPromptSkillPackage({ directoryName, title: '标题助手', prompt: unit.repeat(middle) })) === null) low = middle;
        else high = middle - 1;
      }
      const built = buildPromptSkillPackage({ directoryName, title: '标题助手', prompt: unit.repeat(low) });
      const source = text(built.files[0].base64);
      expect(promptSkillLoadBytes(source)).toBe(Buffer.byteLength(JSON.stringify(JSON.stringify(source))));
      // What the runtime would hand the model for this package (its instructions are at most the whole file), with real ids.
      const result = loadSkillResult({ name: directoryName, description: '标题助手', moduleId: MODULE,
        packageId: '11111111-1111-4111-8111-111111111111', revisionId: '22222222-2222-4222-8222-222222222222',
        packageHash: 'a'.repeat(64) } as Parameters<typeof loadSkillResult>[0], source);
      expect(serializedResultBytes(result), unit).toBeLessThanOrEqual(FREE_RESULT_RESERVE_BYTES);
      expect(serializedResultBytes(result) - promptSkillLoadBytes(source), unit).toBeLessThan(PROMPT_SKILL_RESULT_OVERHEAD_BYTES);
      // one character more is refused, never cut
      expect(problem(() => buildPromptSkillPackage({ directoryName, title: '标题助手', prompt: unit.repeat(low + 1) }))).toBe('TOO_LONG');
    }
    // A 30 KB prompt (the reviewer's example) is far below the old 2 MB ceiling and must not be published.
    expect(problem(() => buildPromptSkillPackage({ directoryName, title: '标题助手', prompt: 'a'.repeat(30_000) }))).toBe('TOO_LONG');
    expect(promptSkillProblemText('TOO_LONG')).toContain('不会自动截断');
  });
});
