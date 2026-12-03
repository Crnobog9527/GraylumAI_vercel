/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// A Skill made from one prompt (Owner 2026-12-03): the admin types a name and a prompt, and this wraps the prompt into the
// smallest standard package, one SKILL.md and one step, published through the same path as an uploaded folder. There is no
// second Skill type: versions, archiving, binding and the runtime treat it like any other package.
// Runs in the browser (the editor builds and reads the package) and in Node (tests), so it uses no Node-only API.

export const PROMPT_SKILL_ENTRY = 'SKILL.md';
/** The same ceiling an uploaded Skill folder has (2 MB). A longer prompt is refused, never cut. */
export const PROMPT_SKILL_MAX_BYTES = 2 * 1024 * 1024;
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
  return { base64: btoa(binary), bytes: bytes.length };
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
  const file = toBase64(`${header(input.directoryName, description)}\n${prompt}\n`);
  if (file.bytes > PROMPT_SKILL_MAX_BYTES) throw new PromptSkillError('TOO_LONG');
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
  TOO_LONG: '提示词太长了（上限约 2 MB 文本），没有保存。请删减后再发布，系统不会自动截断。',
  TITLE: '模块名称不能为空、不能换行，最多 160 个字。',
  MODULE_ID: '模块编号不正确，请关闭后重新打开这个模块。',
};
export const promptSkillProblemText = (problem: PromptSkillProblem) => PROBLEM_TEXT[problem];
