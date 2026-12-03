/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import { useState } from 'react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { parseWorkflowManifest, workflowManifestPath, type WorkflowManifest } from '@repo/api/skills/workflowManifest';
import { isPositioningWorkflow } from '@repo/api/opc/positioningWorkflow';
export { ModuleSettings } from '@/components/admin/ModuleSettings';

export type SkillForm = {
  kind: 'document' | 'social'; directoryName: string; files: { path: string; base64: string }[];
  planResources?: string[]; reportGeneration?: WorkflowManifest['reportGeneration'];
  steps: { title: string; resources: string[]; information?: {id:string;title:string;required:boolean;profileKey?:string;elicitation?:'user_fact'|'agent_proposal'}[] }[]; reviewed: boolean;
  /** POSITIONING-GATE: chosen only when creating a module; later changes use the separate setting card. */
  socialMediaRelated?: boolean;
};
export const emptySkillForm = (): SkillForm => ({ kind: 'document', directoryName: '', files: [],
  steps: [{ title: '', resources: ['SKILL.md'] }], reviewed: false });

/** Package fields sent to skills.saveModule; optional workflow declarations are omitted when absent. */
export const skillPublicationFields = (form: SkillForm) => ({ kind: form.kind, files: form.files, steps: form.steps,
  ...(form.planResources ? { planResources: form.planResources } : {}),
  ...(form.reportGeneration ? { reportGeneration: form.reportGeneration } : {}),
  ...(form.socialMediaRelated !== undefined ? { socialMediaRelated: form.socialMediaRelated } : {}) });

/** Only reads selected files. Never executes a package, follows links, or uploads on selection. */
export async function readSkillFiles(files: FileList | File[]) {
  const selected = Array.from(files);
  if (!selected.length || selected.length > 64 || selected.reduce((n,f) => n + f.size, 0) > 2 * 1024 * 1024)
    throw new Error('请选择 1–64 个文件，总大小不超过 2 MB。');
  const roots = new Set(selected.filter(f => f.webkitRelativePath).map(f => f.webkitRelativePath.split('/')[0]));
  if (roots.size > 1) throw new Error('一次只能导入一个 Skill 文件夹。');
  const result = [];
  let workflow: WorkflowManifest | undefined;
  for (const file of selected) {
    const path = file.webkitRelativePath ? file.webkitRelativePath.split('/').slice(1).join('/') : file.name;
    if (!(/\.(md|ya?ml)$/.test(path)) || /(^|\/)scripts\//.test(path))
      throw new Error(`目前仅支持 Markdown 和 YAML 文本文件。请先移除不受支持的文件：${path}`);
    const bytes = new Uint8Array(await file.arrayBuffer());
    let source: string;
    try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new Error('文件必须使用 UTF-8 编码。'); }
    if (path === workflowManifestPath) workflow = parseWorkflowManifest(source);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    result.push({ path, base64: btoa(binary) });
  }
  if (!result.some(f => f.path === 'SKILL.md')) throw new Error('所选文件夹需要包含 SKILL.md。');
  return { directoryName: [...roots][0] ?? '', files: result, workflow };
}

/**
 * Owner 2026-10-13 (CONTENT-CONVERSATION-DRIVEN G): only a positioning Skill (every step declares questions and one
 * feeds the positioning profile) runs as a guided step flow. The editor states which one this Skill is, and flags a
 * Skill that looks guided but is not, so the administrator can confirm it.
 */
export function guidanceNote(steps: SkillForm['steps']): string {
  if (isPositioningWorkflow({ steps })) return '定位 Skill：在“定位”入口按步骤强引导（提问卡、每步确认）。';
  if (steps.length && steps.every(step => (step.information ?? []).length > 0))
    return '请确认：每一步都声明了问题，但没有问题带 profileKey，所以这不是定位 Skill，不会按步骤强引导，'
      + '步骤只作为 AI 在自由对话里的工作顺序。如果它应当是定位 Skill，请在 workflow.yaml 里给问题加上 profileKey 后重新导入。';
  return '不是定位 Skill：步骤只作为 AI 在自由对话里的工作顺序，不出现步骤工作区、提问卡和确认卡。';
}
export function ModuleSkillEditor({ value, onChange, error, onError, onReadingChange, disabled = false, isNew = false }: {
  value: SkillForm; onChange: (next: SkillForm) => void; error: string; onError: (message: string) => void;
  onReadingChange: (reading: boolean) => void; disabled?: boolean; isNew?: boolean;
}) {
  const socialChoicePending = isNew && value.socialMediaRelated === undefined;
  const [reading, setReading] = useState(false);
  const declaredWorkflow = value.files.some(file=>file.path===workflowManifestPath);
  const patch = (next: Partial<SkillForm>) => onChange({ ...value, ...next, reviewed: false });
  const load = async (files: FileList | null) => {
    if (!files) return;
    setReading(true); onReadingChange(true);
    try {
      const result = await readSkillFiles(files);
      patch({ files:result.files, directoryName:result.directoryName || value.directoryName,
        ...(result.workflow ? {...result.workflow,planResources:result.workflow.planResources,reportGeneration:result.workflow.reportGeneration} : {
          steps:value.steps.map(step=>({ ...step,resources:step.resources.filter(path=>result.files.some(file=>file.path===path)) })),
        }),
      });
      onError('');
    } catch (e) { onError(e instanceof Error ? e.message : '读取文件失败'); } finally { setReading(false); onReadingChange(false); }
  };
  return <fieldset disabled={disabled || reading} className="space-y-4 rounded-lg border border-[var(--border-primary)] p-4">
    <legend className="px-2 font-medium">Skill 文件与步骤</legend>
    {reading && <p role="status">正在读取 Skill 文件…</p>}
    <p className="text-sm text-[var(--text-secondary)]">导入解压后的 Skill 文件夹，支持 SKILL.md、Markdown 参考文件和只读 YAML 模板。文件只对管理员和运行时开放。</p>
    <details>
      <summary className="text-sm">项目保存方式（可选）{value.kind === 'social' ? ' · 已按账号保存' : ''}</summary>
      <label className="mt-2 flex gap-2 text-sm">
        <input aria-label="按社媒账号保存项目" type="checkbox" checked={value.kind === 'social'}
          onChange={e => patch({ kind: e.target.checked ? 'social' : 'document' })} />
        为每个社媒账号保留一个长期项目
      </label>
      <p className="mt-2 text-sm text-[var(--text-secondary)]">默认不关联社媒账号，同一用户使用同一 Skill 时继续原项目。勾选后，用户先选择已获授权的账号，每个账号分别保留项目。只影响项目的保存和访问，不改变 Skill 的分析能力，也不会连接或授权外部账号。</p>
    </details>
    <label className="block text-sm">导入文件夹
      <input aria-label="导入 Skill 文件夹" type="file" multiple {...{ webkitdirectory: '' }}
        onChange={e => void load(e.target.files)} className="mt-2 block w-full" />
    </label>
    <label className="block text-sm">或导入单个 SKILL.md
      <input aria-label="导入单个 SKILL.md" type="file" accept=".md" onChange={e => void load(e.target.files)} className="mt-2 block w-full" />
    </label>
    <label className="block text-sm">Skill 名称（与文件开头的 name 一致）
      <Input aria-label="Skill 名称" value={value.directoryName} onChange={e => patch({ directoryName: e.target.value })} placeholder="如：social-media-commercial-strategist" />
    </label>
    {value.files.length > 0 && <details><summary>已载入 {value.files.length} 个文件</summary><ul className="text-xs break-all">{value.files.map(f => <li key={f.path}>{f.path}</li>)}</ul></details>}
    <p className="text-sm text-[var(--text-secondary)]">{declaredWorkflow
      ? '步骤顺序、名称与问题由 Skill 包中的 workflow.yaml 声明。重新上传并发布后，新定位自动采用新版本。'
      : '当前包没有 workflow.yaml：只重新上传 SKILL.md 不会改变步骤或问题。请在 Skill 包中加入 workflow.yaml；旧包仍可沿用原有手动步骤配置。'}</p>
    <p className="text-sm" data-testid="skill-guidance">{guidanceNote(value.steps)}</p>
    {value.steps.map((step, i) => <div key={i} className="space-y-2 rounded border border-[var(--border-primary)] p-3">
      <div className="flex gap-2 items-center"><span>{i + 1}.</span>
        <Input aria-label={`步骤 ${i + 1} 名称`} value={step.title} disabled={declaredWorkflow} onChange={e => patch({ steps: value.steps.map((s,j) => j === i ? { ...s, title: e.target.value } : s) })} />
        {!declaredWorkflow && <Button type="button" variant="outline" disabled={value.steps.length === 1} onClick={() => patch({ steps: value.steps.filter((_,j) => j !== i) })}>删除</Button>}
      </div>
      {declaredWorkflow && <ul className="pl-5 list-disc text-sm">{(step.information??[]).map(field=><li key={field.id}>{field.title}{field.required?' · 必需':''}</li>)}</ul>}
      <details><summary className="text-sm">本步骤给 AI 阅读的资料（{step.resources.filter(path => value.files.some(f => f.path === path)).length}）</summary>
        <p className="text-xs text-[var(--text-secondary)]">选择这个步骤需要的补充方法或模板，例如对标步骤用对标分析资料。只供 AI 阅读，不要求最终用户上传。SKILL.md 是各步骤共用的主说明。</p>
        {value.files.length === 0 && <p className="text-sm">请先导入 Skill 文件，导入后可在这里选择资料。</p>}
        {value.files.map(f => <label key={f.path} className="flex gap-2 text-sm py-1 break-all">
          <input type="checkbox" disabled={declaredWorkflow} checked={step.resources.includes(f.path)} onChange={e => patch({ steps: value.steps.map((s,j) => j === i ? { ...s, resources: e.target.checked ? [...s.resources,f.path] : s.resources.filter(p => p !== f.path) } : s) })} />{f.path}
        </label>)}
      </details>
    </div>)}
    {!declaredWorkflow && <Button type="button" variant="outline" disabled={value.steps.length >= 32} onClick={() => patch({ steps: [...value.steps, { title: '', resources: ['SKILL.md'] }] })}>添加步骤</Button>}
    {isNew && <NewSkillSocialChoice value={value.socialMediaRelated} onChange={socialMediaRelated => patch({ socialMediaRelated })} />}
    <label className="flex gap-2 text-sm">
      <input type="checkbox" checked={value.reviewed} disabled={socialChoicePending}
        onChange={e => onChange({ ...value, reviewed: e.target.checked })} />
      我已检查步骤顺序和各步使用的参考文件{socialChoicePending ? '（请先选择是否与社交媒体相关）' : ''}
    </label>
    <p className="text-xs text-[var(--text-secondary)]">对话模型使用上方指定模型；整理成果使用 AI 模型页单独配置的汇总模型。</p>
    {error && <p role="alert" className="text-red-400">{error}</p>}
  </fieldset>;
}

/** New modules must answer this before publishing, so a social media Skill is never enabled unflagged. */
export function NewSkillSocialChoice({ value, onChange }: { value: boolean | undefined; onChange: (next: boolean) => void }) {
  return <fieldset className="space-y-1 rounded border border-[var(--border-primary)] p-3 text-sm">
    <legend className="px-1 font-medium">与社交媒体相关（必选）</legend>
    <label className="flex gap-2"><input type="radio" name="new-skill-social" checked={value === true}
      onChange={() => onChange(true)} />是：还没有确认定位的用户不能使用这个 Skill</label>
    <label className="flex gap-2"><input type="radio" name="new-skill-social" checked={value === false}
      onChange={() => onChange(false)} />否</label>
    <p className="text-xs text-[var(--text-secondary)]">定位 Skill 本身请选“否”。发布后可在下方“与社交媒体相关”卡片里修改。</p>
  </fieldset>;
}
