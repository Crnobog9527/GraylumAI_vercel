/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// The admin "功能模块" page in a real browser with the server calls replaced: what each control sends, word for word.
// Written against the page while it was one 1322-line file; it has to keep passing unchanged when the page is split.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, expect as browserExpect, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildPromptSkillPackage, promptSkillDirectoryName } from '@repo/api/skills/promptPackage';

// A module whose Skill this page once wrote from one prompt (version 3 of it).
const WRITTEN = '0e26a63b-7223-4ea4-aafc-2a3190c78761';
const writtenPackage = buildPromptSkillPackage({ directoryName: promptSkillDirectoryName(WRITTEN), title: '标题助手', prompt: '旧提示词' });

let browser: Browser;
let code: string;
const entry = fileURLToPath(new URL('./__prompts_fixture__.js', import.meta.url));
beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const vite = createRequire(require.resolve('vitest/package.json')).resolve('vite');
  const { build } = await import(pathToFileURL(vite).href);
  const source = fileURLToPath(new URL('./page.tsx', import.meta.url));
  const mock = `
    if (!globalThis.crypto.randomUUID) { let n = 0;
      globalThis.crypto.randomUUID = () => '00000000-0000-4000-8000-' + String(++n).padStart(12, '0'); }
    const mod = over => ({ id: 'm1', title: '写作助手', description: '一句话说明', full_description: null, prompt_content: 'PROMPT',
      system_prompt: null, user_prompt_template: null, model_id: null, platform: 'all', features: null, examples: '["例一","例二"]',
      preparation_questions: null, icon: 'Wand2', image_url: null, badge_type: null, badge_text: null, credits_display: null,
      category: 'writing', is_featured: false, active: true, sort_order: 3, created_at: '2026-01-02T00:00:00Z',
      updated_at: '2026-01-02T00:00:00Z', skill_id: null, ...over });
    const modules = [mod({}), mod({ id: 'm2', title: '营销文案', description: null, prompt_content: 'P2', category: 'marketing',
      active: false, is_featured: true, examples: null }), ...(window.withSkills ? [
      mod({ id: 'm3', title: '定位', prompt_content: null, skill_id: 's1', active: true }),
      mod({ id: 'm4', title: '定位旧入口', prompt_content: null, skill_id: 's1', active: false }),
      mod({ id: '${WRITTEN}', title: '标题助手', prompt_content: null, skill_id: 's2', model_id: 'model-a', active: false })] : [])];
    const skill = over => ({ id: 's1', skill_key: 'positioning', draft_content: '', status: 'published', published_version: 18,
      published_content_hash: 'ab'.repeat(32), published_at: '2026-11-01T00:00:00Z', ...over });
    const skills = [skill({}), skill({ id: 's2', skill_key: 'weekly-topics', published_version: 4 }),
      skill({ id: 's3', skill_key: 'retired', status: 'archived', published_version: 2 })];
    const dashboard = { modules, prompts: modules, total: 2, models: [{ id: 'model-a', name: '模型 A' }],
      stats: { total: 2, active: 1, inactive: 1, featured: 1, byCategory: { writing: 1, marketing: 1 } } };
    window.calls = []; window.queries = [];
    const mutation = name => ({ useMutation: options => ({ isPending: false, mutate: (input, extra) => {
      window.calls.push([name, input]);
      if (window.failNext) { window.failNext = false; void options?.onError?.(new Error('boom')); return; }
      void options?.onSuccess?.({ deletedIds: input?.ids ?? [] }, input);
      void extra?.onSuccess?.({}, input);
    } }) });
    export const trpc = {
      useUtils: () => ({
        admin: { getPromptsDashboard: { cancel: async () => {}, setData: () => {}, invalidate: async () => {} } },
        // skills.list answers in pages, as the server does (the second page holds the last Skill)
        skills: { readModule: { fetch: async ({ id }) => id !== '${WRITTEN}' ? null : { skillId: 's2', expectedVersion: 3,
          directoryName: ${JSON.stringify(writtenPackage.directoryName)}, files: ${JSON.stringify(writtenPackage.files)},
          workflow: { kind: 'document', steps: ${JSON.stringify(writtenPackage.steps)} } } },
          list: { invalidate: async () => {}, fetch: async ({ offset }) => {
            window.skillReads = (window.skillReads ?? 0) + 1;
            return { skills: offset === 0 ? skills.slice(0, 2) : skills.slice(2), total: skills.length }; } },
          // every module's binding, including one in another category that the table does not show
          moduleBindings: { invalidate: async () => {}, fetch: async () => ({ complete: !window.partialBindings, modules: [
            ...modules.map(m => ({ id: m.id, title: m.title, skill_id: m.skill_id, active: m.active })),
            { id: 'elsewhere', title: '别的分类里的模块', skill_id: 's1', active: true }] }) } },
      }),
      settings: { getSummaryModels: { useQuery: () => ({ data: [{ id: 'model-a', name: '模型 A', available: true }] }) } },
      skills: { saveModule: mutation('saveSkill'), archive: mutation('archiveSkill'), bindModule: mutation('bindModule') },
      admin: {
        getPromptsDashboard: { useQuery: input => { window.queries.push(input);
          return { data: dashboard, isLoading: false, error: null, refetch: async () => ({}) }; } },
        createPrompt: mutation('createPrompt'), updatePrompt: mutation('updatePrompt'), removePrompts: mutation('removePrompts'),
        batchUpdatePrompts: mutation('batchUpdatePrompts'), batchSetPromptActive: mutation('batchSetPromptActive'),
        batchDeletePrompts: mutation('batchDeletePrompts'),
      },
    };
  `;
  const bundle = await build({
    configFile: false, logLevel: 'silent', define: { 'process.env.NODE_ENV': JSON.stringify('development') },
    oxc: { jsx: { runtime: 'automatic' } },
    resolve: { alias: { '@': fileURLToPath(new URL('../../../../', import.meta.url)) } },
    plugins: [{ name: 'prompts-local-fixture', enforce: 'pre', resolveId(id: string) {
      if (id === entry) return id;
      if (id === '@/trpc/client' || id.endsWith('/trpc/client')) return '\0prompts-trpc';
      // The per-module setting cards have their own tests; here only whether they are shown matters.
      if (id.endsWith('/components/admin/ModuleSettings')) return '\0prompts-module-settings';
    }, load(id: string) {
      if (id === '\0prompts-trpc') return mock;
      if (id === '\0prompts-module-settings') return `import React from 'react';
        export const ModuleSettings = () => React.createElement('div', { 'data-testid': 'module-settings' });`;
      if (id === entry) return `import React from 'react'; import { createRoot } from 'react-dom/client';
        import Page from ${JSON.stringify(source)};
        createRoot(document.getElementById('root')).render(React.createElement(Page));`;
    } }],
    build: { write: false, minify: false, lib: { entry, name: 'PromptsTest', formats: ['iife'] } },
  });
  const output = Array.isArray(bundle) ? bundle[0].output : bundle.output;
  code = output.find((item: { type: string }) => item.type === 'chunk').code;
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await chromium.launch({ executablePath: existsSync(chrome) ? chrome : undefined, headless: true });
}, 60000);
afterAll(async () => { await browser?.close(); });

async function open(withSkills = false) {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.abort());
  await page.setContent('<div id="root"></div>');
  if (withSkills) await page.evaluate('window.withSkills = true');
  await page.addScriptTag({ content: code });
  return { page, errors };
}
const calls = (page: Page) => page.evaluate('window.calls') as Promise<[string, unknown][]>;
const stat = (page: Page, label: string) => page.getByText(label, { exact: true }).locator('xpath=following-sibling::p');

it('the list: counts, row actions, the category filter and every batch action send what the page shows', async () => {
  const { page, errors } = await open();
  try {
    const first = page.getByTestId('admin-prompt-row-m1');
    const second = page.getByTestId('admin-prompt-row-m2');
    await browserExpect(first.getByTestId('admin-prompt-name')).toHaveText('写作助手');
    await browserExpect(first).toContainText('一句话说明');
    await browserExpect(first).toContainText('内容创作');
    await browserExpect(first).toContainText('展示中');
    await browserExpect(second).toContainText('P2');
    await browserExpect(second).toContainText('已下架');
    await browserExpect(second).toContainText('精选');
    await browserExpect(stat(page, '总模块')).toHaveText('2');
    await browserExpect(stat(page, '前台展示')).toHaveText('1');
    await browserExpect(stat(page, '精选置顶')).toHaveText('1');
    expect(await page.evaluate('window.queries[0]')).toEqual({ limit: 50 });

    await page.getByTestId('admin-prompt-toggle-m1').click();
    await first.getByText('普通', { exact: true }).click();
    expect(await calls(page)).toEqual([['updatePrompt', { id: 'm1', active: false }], ['updatePrompt', { id: 'm1', isFeatured: true }]]);

    await page.getByTestId('admin-prompt-delete-m1').click();
    const confirm = page.getByRole('dialog');
    await browserExpect(confirm.getByText('删除功能模块')).toBeVisible();
    await browserExpect(confirm).toContainText('确定删除“写作助手”吗？');
    await confirm.getByTestId('admin-module-confirm').click();
    expect((await calls(page))[2]).toEqual(['removePrompts', { ids: ['m1'] }]);
    await browserExpect(confirm).toHaveCount(0);

    await page.getByLabel('Select all modules').click();
    await browserExpect(page.getByText('已选择 2 个模块')).toBeVisible();
    await page.getByRole('button', { name: '批量启用' }).click();
    expect((await calls(page))[3]).toEqual(['batchSetPromptActive', { ids: ['m1', 'm2'], active: true }]);
    await browserExpect(page.getByText(/已选择 \d+ 个模块/)).toHaveCount(0);

    await page.getByLabel('Select module 营销文案').click();
    await page.getByRole('button', { name: '批量下架' }).click();
    await browserExpect(confirm.getByText('下架功能模块')).toBeVisible();
    await browserExpect(confirm).toContainText('确定下架选中的 1 个模块 吗？');
    await confirm.getByTestId('admin-module-confirm').click();
    expect((await calls(page))[4]).toEqual(['batchDeletePrompts', { ids: ['m2'] }]);

    await page.getByLabel('Select module 写作助手').click();
    await page.getByRole('button', { name: '删除选中' }).click();
    await browserExpect(confirm).toContainText('确定删除“1 个模块”吗？');
    await confirm.getByRole('button', { name: '取消' }).click();
    await page.getByRole('button', { name: '批量编辑' }).click();
    const batch = page.getByRole('dialog');
    await browserExpect(batch.getByText('批量编辑共享字段')).toBeVisible();
    // Nothing chosen: nothing is sent and the dialog stays (the toast host lives in the layout, not in this page).
    await batch.getByRole('button', { name: '应用到选中项' }).click();
    expect(await calls(page)).toHaveLength(5);
    await browserExpect(batch.getByText('批量编辑共享字段')).toBeVisible();
    await batch.getByRole('combobox').nth(2).click();
    await page.getByRole('option', { name: '清空模型限制' }).click();
    await batch.getByRole('combobox').nth(4).click();
    await page.getByRole('option', { name: '设为精选' }).click();
    await batch.getByRole('button', { name: '应用到选中项' }).click();
    expect((await calls(page))[5]).toEqual(['batchUpdatePrompts', { ids: ['m1'], patch: { modelId: null, isFeatured: true } }]);
    await browserExpect(batch).toHaveCount(0);

    await page.getByRole('tab', { name: '营销文案' }).click();
    expect(await page.evaluate('window.queries.at(-1)')).toEqual({ limit: 50, category: 'marketing' });
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

type Sent = { moduleId: string; directoryName: string; files: { path: string; base64: string }[] } & Record<string, unknown>;
const decoded = (base64: string) => Buffer.from(base64, 'base64').toString('utf8');
async function pickModel(page: Page) {
  await page.getByRole('dialog').getByText('对话模型 *').locator('xpath=following-sibling::button').click();
  await page.getByRole('option', { name: '模型 A' }).click();
}

it('the editor dialog: one prompt is published as a Skill, later saves are new versions of the same Skill', async () => {
  const { page, errors } = await open(true);
  try {
    // New module: a name, a model, a prompt and the social media answer are all it takes.
    await page.getByRole('button', { name: '新建模块' }).click();
    const dialog = page.getByRole('dialog');
    const save = dialog.getByTestId('prompt-save');
    await browserExpect(dialog.getByText('新建功能模块')).toBeVisible();
    await browserExpect(dialog.getByLabel('功能类型')).toHaveValue('prompt');
    await dialog.getByTestId('prompt-name-input').fill('短视频脚本');
    await dialog.getByTestId('prompt-description-input').fill('卡片说明');
    await dialog.getByTestId('prompt-content-input').fill('你是短视频脚本助手。\n每次给三个开头。');
    await dialog.getByPlaceholder('每行一个').first().fill('快\n\n 准 ');
    await browserExpect(save).toBeDisabled(); // no model yet
    await pickModel(page);
    await browserExpect(save).toBeDisabled(); // the social media question is not answered yet
    await dialog.getByRole('radio', { name: /^否/ }).check();
    await browserExpect(save).toHaveText('保存并发布');
    await save.click();
    await browserExpect(dialog).toHaveCount(0);
    const [[name, sent]] = await calls(page) as [[string, Sent]];
    expect(name).toBe('saveSkill');
    // the Skills are read again after a publication (two pages on opening, two after), so the new version shows without a reload
    expect(await page.evaluate('window.skillReads')).toBe(4);
    expect(sent).toMatchObject({ expectedUpdatedAt: null, expectedVersion: 0, kind: 'document', socialMediaRelated: false,
      resourcePlanReviewed: true, steps: [{ title: '短视频脚本', resources: ['SKILL.md'] }],
      module: { title: '短视频脚本', description: '卡片说明', model_id: 'model-a', features: '["快","准"]', active: true } });
    // the internal name comes from the whole module id, and the file carries the prompt word for word
    expect(sent.directoryName).toBe(promptSkillDirectoryName(sent.moduleId));
    expect(sent.files.map(file => file.path)).toEqual(['SKILL.md']);
    expect(decoded(sent.files[0].base64).endsWith('\n你是短视频脚本助手。\n每次给三个开头。\n')).toBe(true);
    expect(decoded(sent.files[0].base64)).toContain('description: "卡片说明"');

    // A module this page wrote opens as its prompt again; saving publishes the next version under the same name.
    await page.getByTestId(`admin-prompt-edit-${WRITTEN}`).click();
    await browserExpect(dialog.getByLabel('功能类型')).toHaveValue('prompt');
    await browserExpect(dialog.getByLabel('功能类型')).toBeDisabled();
    await browserExpect(dialog.getByTestId('prompt-content-input')).toHaveValue('旧提示词');
    await browserExpect(dialog.getByRole('radio')).toHaveCount(0); // asked only for a first Skill
    await browserExpect(dialog.getByTestId('module-settings')).toHaveCount(1); // its separate settings stay reachable
    await dialog.getByTestId('prompt-content-input').fill('  ');
    await browserExpect(save).toBeDisabled(); // an empty prompt is not published
    await dialog.getByTestId('prompt-content-input').fill('新提示词');
    await save.click();
    await browserExpect(dialog).toHaveCount(0);
    const again = (await calls(page))[1][1] as Sent;
    expect(again).toMatchObject({ moduleId: WRITTEN, skillId: 's2', expectedVersion: 3, directoryName: writtenPackage.directoryName,
      expectedUpdatedAt: '2026-01-02T00:00:00Z' });
    expect(again).not.toHaveProperty('socialMediaRelated');
    expect(decoded(again.files[0].base64).endsWith('\n新提示词\n')).toBe(true);

    // The folder kind is unchanged: it waits for an imported, reviewed Skill.
    await page.getByRole('button', { name: '新建模块' }).click();
    await dialog.getByTestId('prompt-name-input').fill('定位 Skill');
    await dialog.getByLabel('功能类型').selectOption('skill');
    await browserExpect(save).toHaveText('发布 Skill 与模块');
    await browserExpect(save).toBeDisabled();
    await browserExpect(dialog.getByTestId('prompt-content-input')).toHaveCount(0);
    await dialog.getByRole('button', { name: '取消' }).click();
    await browserExpect(dialog).toHaveCount(0);
    expect(await calls(page)).toHaveLength(2);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it('the Skill behind a module: version and status in the list, archive and rebinding only after a confirmation', async () => {
  const { page, errors } = await open(true);
  try {
    // a module without a Skill says so; Skill modules show the published version and status, never the internal key
    await browserExpect(page.getByTestId('admin-prompt-skill-m1')).toHaveText(/^还没有 Skill/);
    await browserExpect(page.getByTestId('admin-prompt-skill-m3')).toHaveText(/Skill · 第 18 版.*已发布/);

    const panel = page.getByTestId('admin-module-skill-dialog');
    // a module without a Skill opens the same panel: an existing published Skill can be bound to it, nothing can be archived
    await page.getByRole('button', { name: '管理 营销文案 的 Skill' }).click();
    await browserExpect(panel).toContainText('这个模块现在没有 Skill');
    await browserExpect(panel.getByTestId('admin-module-skill-archive')).toBeDisabled();
    await browserExpect(panel.getByRole('button', { name: '解除绑定' })).toBeDisabled();
    await panel.getByTestId('admin-module-skill-target').click();
    await browserExpect(page.getByRole('option')).toHaveCount(2); // both published Skills, read across both pages; never the archived one
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await browserExpect(panel).toHaveCount(0);

    await page.getByRole('button', { name: '管理 定位 的 Skill' }).click();
    // the module in another category counts too: an archive stops it as well
    await browserExpect(panel).toContainText('共 3 个模块在用这个 Skill：定位、定位旧入口、别的分类里的模块');
    // a module on the shelf cannot be rebound: the page says what to do first
    await browserExpect(panel).toContainText('先在列表里把它下架');
    await browserExpect(panel.getByRole('button', { name: '解除绑定' })).toHaveCount(0);

    // archiving asks first and names every module it stops; cancelling sends nothing
    await panel.getByTestId('admin-module-skill-archive').click();
    const confirm = page.getByTestId('admin-confirm-dialog');
    await browserExpect(confirm).toContainText('归档这个 Skill？');
    await browserExpect(confirm).toContainText('「定位」、「定位旧入口」、「别的分类里的模块」');
    await browserExpect(confirm.getByLabel(/原因/)).toHaveCount(0); // nothing would store it, so it is not asked for
    await confirm.getByRole('button', { name: '取消' }).click();
    expect(await calls(page)).toEqual([]);
    // a failure stays in the confirmation; the retry goes through, refreshes and closes it
    await panel.getByTestId('admin-module-skill-archive').click();
    await page.evaluate('window.failNext = true');
    await confirm.getByRole('button', { name: '确认归档' }).click();
    await browserExpect(confirm.getByRole('alert')).toContainText('没有保存');
    await confirm.getByRole('button', { name: '确认归档' }).click();
    await browserExpect(confirm).toHaveCount(0);
    expect(await calls(page)).toEqual([['archiveSkill', { id: 's1' }], ['archiveSkill', { id: 's1' }]]);
    expect(await page.evaluate('window.skillReads')).toBe(4); // two pages when the page opened, two again after the archive
    await page.keyboard.press('Escape');
    await browserExpect(panel).toHaveCount(0);

    // an off-the-shelf module can switch to another published Skill (never an archived one) or drop its binding
    await page.getByRole('button', { name: '管理 定位旧入口 的 Skill' }).click();
    await panel.getByTestId('admin-module-skill-target').click();
    await browserExpect(page.getByRole('option')).toHaveText(['「标题助手」的 Skill · 第 4 版']); // named by the module that uses it
    await page.getByRole('option').first().click();
    await panel.getByRole('button', { name: '更换绑定' }).click();
    await browserExpect(confirm.locator('dd')).toHaveText(/「定位」、「定位旧入口」、「别的分类里的模块」的 Skill（第 18 版）.*「标题助手」的 Skill（第 4 版）/);
    await confirm.getByRole('button', { name: '确认更换' }).click();
    await panel.getByRole('button', { name: '解除绑定' }).click();
    await browserExpect(confirm).toContainText('不能上架');
    await confirm.getByRole('button', { name: '确认解除' }).click();
    expect((await calls(page)).slice(2)).toEqual([
      ['bindModule', { id: 'm4', skillId: 's2' }], ['bindModule', { id: 'm4', skillId: null }]]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it('does not offer an archive when the bindings of every module could not be read in full', async () => {
  const page = await browser.newPage();
  try {
    await page.route('**/*', route => route.abort());
    await page.setContent('<div id="root"></div>');
    await page.evaluate('window.withSkills = true; window.partialBindings = true');
    await page.addScriptTag({ content: code });
    await page.getByRole('button', { name: '管理 定位 的 Skill' }).click();
    const panel = page.getByTestId('admin-module-skill-dialog');
    await browserExpect(panel.getByRole('alert')).toContainText('暂时不能归档');
    await browserExpect(panel.getByTestId('admin-module-skill-archive')).toBeDisabled();
    // 刷新 reads the Skills and the bindings again, not only the module list: once they come back whole, archiving is offered
    await page.keyboard.press('Escape');
    await page.evaluate('window.partialBindings = false');
    const before = await page.evaluate('window.skillReads') as number;
    await page.getByRole('button', { name: '刷新' }).click();
    await browserExpect.poll(() => page.evaluate('window.skillReads')).toBe(before + 2);
    await page.getByRole('button', { name: '管理 定位 的 Skill' }).click();
    await browserExpect(panel.getByRole('alert')).toHaveCount(0);
    await browserExpect(panel.getByTestId('admin-module-skill-archive')).toBeEnabled();
  } finally { await page.close(); }
}, 30000);
