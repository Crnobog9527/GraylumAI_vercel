/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// A Skill made from one prompt (Owner 2026-12-03): the admin types a name and a prompt, and this wraps the prompt into the
// smallest standard package, one SKILL.md and one step, published through the same path as an uploaded folder. There is no
// second Skill type: versions, archiving, binding and the runtime treat it like any other package.
// Runs in the browser (the editor builds and reads the package) and in Node (tests), so it uses no Node-only API.

export const PROMPT_SKILL_ENTRY = 'SKILL.md';
/**
 * What a conversation can load at once. The chat runtime gives one loaded Skill FREE_RESULT_RESERVE_BYTES (turn/tools/plan.ts,
 * 24,576) for its whole tool result, serialized twice (turn/skills/skillCatalog.ts `serializedResultBytes`), and silently
 * leaves a larger Skill out of the catalogue: it would be published and never usable. So the prompt is measured the same
 * way here, with room kept for the result's own fields (name, ids, hash), and a longer one is refused, never cut.
 * promptPackage.test.ts holds this number to the runtime's.
 */
export const PROMPT_SKILL_LOAD_BYTES = 24_576;
export const PROMPT_SKILL_RESULT_OVERHEAD_BYTES = 1_024;
/** Bytes the SKILL.md text takes once the runtime has serialized it twice. */
export const promptSkillLoadBytes = (skillFile: string) => new TextEncoder().encode(JSON.stringify(JSON.stringify(skillFile))).length;
const SOURCE_LINE = '  source: graylum-prompt';

export type PromptSkillProblem = 'EMPTY' | 'TOO_LONG' | 'TITLE' | 'MODULE_ID';
export class PromptSkillError extends Error {
  constructor(readonly problem: PromptSkillProblem) { super(`PROMPT_SKILL_${problem}`); }
}

/**
 * The package's internal name. It is derived from the whole module id, so it is the same on every later version and two
 * modules can never get the same one.
 */
export function promptSkillDirectoryName(moduleId: string): string {
  const hex = moduleId.replaceAll('-', '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) throw new PromptSkillError('MODULE_ID');
  return `prompt-${hex}`;
}

const toBase64 = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return { base64: btoa(binary) };
};
const fromBase64 = (base64: string) => {
  const binary = atob(base64);
  return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, char => char.charCodeAt(0)));
};

const header = (directoryName: string, description: string) =>
  `---\nname: ${directoryName}\ndescription: ${JSON.stringify(description)}\nmetadata:\n${SOURCE_LINE}\n---\n`;

/** What skills.saveModule needs for a prompt-only Skill. `directoryName` is kept from the published package when there is one. */
export function buildPromptSkillPackage(input: { directoryName: string; title: string; description?: string | null; prompt: string }) {
  const title = input.title.trim();
  if (!title || title.length > 160 || /[\r\n\x00-\x1f]/.test(title)) throw new PromptSkillError('TITLE');
  const prompt = input.prompt.replace(/\r\n/g, '\n').trim();
  if (!prompt) throw new PromptSkillError('EMPTY');
  // The description is the catalogue line the runtime shows the model; one line, within the format's 1024 characters.
  const description = [...(input.description?.trim() || title).replace(/\s+/g, ' ')].slice(0, 1024).join('');
  const text = `${header(input.directoryName, description)}\n${prompt}\n`;
  if (promptSkillLoadBytes(text) + PROMPT_SKILL_RESULT_OVERHEAD_BYTES > PROMPT_SKILL_LOAD_BYTES) throw new PromptSkillError('TOO_LONG');
  const file = toBase64(text);
  return {
    kind: 'document' as const,
    directoryName: input.directoryName,
    files: [{ path: PROMPT_SKILL_ENTRY, base64: file.base64 }],
    steps: [{ title, resources: [PROMPT_SKILL_ENTRY] }],
  };
}

/** The prompt of a package this module wrote, or null for any other package (an uploaded folder is never shown as a prompt). */
export function readPromptSkillPackage(files: ReadonlyArray<{ path: string; base64: string }>): { prompt: string } | null {
  if (files.length !== 1 || files[0].path !== PROMPT_SKILL_ENTRY) return null;
  let text: string;
  try { text = fromBase64(files[0].base64); } catch { return null; }
  const match = text.match(/^---\n([\s\S]*?)\n---\n/);
  if (!match || !match[1].split('\n').includes(SOURCE_LINE)) return null;
  return { prompt: text.slice(match[0].length).trim() };
}

const PROBLEM_TEXT: Record<PromptSkillProblem, string> = {
  EMPTY: '请先填写提示词。',
  TOO_LONG: '提示词太长了，没有保存。一次对话最多能带约 7000 个汉字（或约 2 万个英文字符）的提示词，更长的发布了用户也用不了。请删减后再发布，系统不会自动截断。',
  TITLE: '模块名称不能为空、不能换行，最多 160 个字。',
  MODULE_ID: '模块编号不正确，请关闭后重新打开这个模块。',
};
export const promptSkillProblemText = (problem: PromptSkillProblem) => PROBLEM_TEXT[problem];
