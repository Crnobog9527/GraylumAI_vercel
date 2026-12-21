/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { randomUUID } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
import { prepareModuleSkill, saveModuleSkill, type ModuleSkillInput } from '../skills/modulePublication';
import { parseWorkflowManifest } from '../skills/workflowManifest';
import { workflowSchema } from '../artifacts/workflow';
import { makePackage } from './fixtures/artifacts';

// ADMIN-SECRETS OR-1: the platform OpenRouter key is filled in unless a test says otherwise.
const keyState = vi.hoisted(() => ({ configured: true }));
vi.mock('../models/openRouterKey', () => ({ openRouterKeyConfigured: async () => keyState.configured }));
// POSITIONING-FIX: the module's model is admitted here (moduleModelAdmission.test.ts covers the check itself).
const admission = vi.hoisted(() => ({ ok: true, current: null as string | null, checked: [] as string[] }));
vi.mock('../turn/admission/moduleModelAdmission', () => ({
  ModuleModelRefused: class extends Error { constructor(readonly text: string) { super('MODULE_MODEL_NOT_ADMITTED'); } },
  moduleModelAdmission: async (_db: unknown, id: string) => {
    admission.checked.push(id); return admission.ok ? { ok: true } : { ok: false, reason: 'no_route', text: '没有可用线路' }; } }));
export function moduleInput(): ModuleSkillInput {
  const pack = makePackage();
  return { moduleId: randomUUID(), skillId: pack.id, revisionId: pack.revisionId, requestId: pack.requestId,
    expectedUpdatedAt: null, expectedVersion: 0, directoryName: 'synthetic-method', kind: 'document', socialMediaRelated: false,
    files: pack.files, steps: [{ title: '需求', resources: ['references/step-0.md'] }, { title: '成果', resources: ['SKILL.md'] }],
    resourcePlanReviewed: true, module: { title: 'Synthetic private method', description: null, full_description: null,
      model_id: randomUUID(), platform: 'all', category: 'analysis', icon: 'Wand2', image_url: null,
      badge_type: null, badge_text: null, credits_display: null, sort_order: 0, active: true, is_featured: false,
      features: null, examples: null, preparation_questions: null },
  };
}

// MODEL-REASONING: a Skill model needs a checked "interactive" reasoning setting.
const configuredReasoning={reasoning:{route:'deepinfra',purposes:{interactive:{mode:'off',wire:'reasoning_effort'}},catalog:{
 fetchedAt:'2026-09-29T00:00:00.000Z',model:'qwen/qwen3.8-27b',
 reasoning:{mandatory:false,defaultEnabled:true,supportedEfforts:['low'],defaultEffort:'low',supportsMaxTokens:false},
 endpoints:[{tag:'deepinfra',providerName:'DeepInfra',supportedParameters:['tools','reasoning_effort'],contextLength:10000,maxCompletionTokens:4096}]}}};

describe('administrator module publication', () => {
  it('preserves exact files and creates sequential dependencies and report sections', () => {
    const input = moduleInput(), result = prepareModuleSkill(input);
    expect(result.files).toEqual(input.files);
    expect(result.workflow.steps[1].dependsOn).toEqual(['step-1']);
    expect(result.workflow.report.sections).toEqual([{ title: '需求', stepId: 'step-1' }, { title: '成果', stepId: 'step-2' }]);
    expect(result.descriptor.tasks).toEqual({});
  });
  it('accepts YAML as read-only bytes, including tags without interpreting them', () => {
    const input = moduleInput(), base64 = Buffer.from('state: !!custom tagged\n').toString('base64');
    input.files.push({ path: 'assets/state.yaml', base64 });
    input.steps[0].resources.push('assets/state.yaml');
    const result = prepareModuleSkill(input);
    expect(result.files.at(-1)?.base64).toBe(base64);
    expect(result.descriptor.files.at(-1)?.mediaType).toBe('text/yaml');
  });
  it.each(['scripts/run.md', '../secret.md', 'asset.js', 'image.png'])('rejects unsupported or escaping path %s', path => {
    const input = moduleInput(); input.files.push({ path, base64: 'YQ==' });
    expect(() => prepareModuleSkill(input)).toThrow();
  });
  it('rejects missing resources, invalid entry and unreviewed plans before any write', async () => {
    for (const change of [
      (x: ModuleSkillInput) => { x.steps[0].resources = ['missing.md']; },
      (x: ModuleSkillInput) => { x.files[0].base64 = Buffer.from('no metadata').toString('base64'); },
      (x: ModuleSkillInput) => { x.resourcePlanReviewed = false as true; },
    ]) { const db = { rpc: vi.fn() }, input = moduleInput(); change(input);
      await expect(saveModuleSkill(db as any, randomUUID(), input)).rejects.toThrow(); expect(db.rpc).not.toHaveBeenCalled(); }
  });
  it('writes package, binding, workflow and visibility through one atomic RPC with server actor', async () => {
    const input = moduleInput(), actor = randomUUID(), db = { from:()=>({select(){return this;},eq(){return this;},maybeSingle:async()=>({data:null,error:null}),single:async()=>({data:{id:input.module.model_id,name:'Qwen',model_id:'qwen/qwen3.8-27b',provider:'openai',is_active:'true',max_tokens:4096,input_limit:800000,api_endpoint:'',config:configuredReasoning},error:null})}), rpc: vi.fn().mockResolvedValue({ data: { moduleId: input.moduleId }, error: null }) };
    await saveModuleSkill(db as any, actor, input);
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('admin_publish_skill_module', expect.objectContaining({
      p_actor_id: actor, p_metadata: input.module, p_expected_updated_at: null, p_request_id: input.requestId,
    }));
  });
  it('reports the POSITIONING-GATE refusal distinctly and keeps other database failures generic', async () => {
    const model = {data:{id:'',name:'Qwen',model_id:'qwen/qwen3.8-27b',provider:'openai',is_active:'true',max_tokens:4096,input_limit:800000,api_endpoint:'',config:configuredReasoning},error:null};
    const db = (message: string) => ({ from:()=>({select(){return this;},eq(){return this;},maybeSingle:async()=>({data:null,error:null}),single:async()=>model}),
      rpc: vi.fn().mockResolvedValue({ data: null, error: { code: 'P0001', message } }) });
    await expect(saveModuleSkill(db('SOCIAL_MEDIA_FLAG_POSITIONING_SKILL') as never, randomUUID(), moduleInput()))
      .rejects.toThrow(/^SOCIAL_MEDIA_FLAG_POSITIONING_SKILL$/);
    await expect(saveModuleSkill(db('secret detail') as never, randomUUID(), moduleInput())).rejects.toThrow('Skill 发布未完成');
  });
  it.each([
    ['no reasoning config', undefined, '请先在模型管理的"思考设置"里设置"交互对话"'],
    ['only an organizer setting', {reasoning:{...configuredReasoning.reasoning,purposes:{organize:{mode:'provider_default'}}}}, '请先在模型管理的"思考设置"里设置"交互对话"'],
    ['a route without tools', {reasoning:{...configuredReasoning.reasoning,catalog:{...configuredReasoning.reasoning.catalog,
      endpoints:[{...configuredReasoning.reasoning.catalog.endpoints[0],supportedParameters:['reasoning_effort']}]}}}, '不支持工具调用'],
    // A model outside the old fixed list (artifacts/modelPolicy.ts) is publishable once configured.
  ])('refuses a Skill model with %s before publishing', async (_name, config, message) => {
    const input = moduleInput(), db = { from:()=>({select(){return this;},eq(){return this;},maybeSingle:async()=>({data:null,error:null}),single:async()=>({data:{id:input.module.model_id,name:'Qwen',
      model_id:'qwen/qwen3.8-27b',provider:'openai',is_active:'true',max_tokens:4096,input_limit:800000,api_endpoint:'',config},error:null})}),
      rpc: vi.fn() };
    await expect(saveModuleSkill(db as any, randomUUID(), input)).rejects.toThrow(message); expect(db.rpc).not.toHaveBeenCalled();
  });
  it('refuses publishing while the platform OpenRouter key is not filled in', async () => {
    const input = moduleInput(), db = { from:()=>({select(){return this;},eq(){return this;},maybeSingle:async()=>({data:null,error:null}),single:async()=>({data:{id:input.module.model_id,name:'Qwen',
      model_id:'qwen/qwen3.8-27b',provider:'openai',is_active:'true',max_tokens:4096,input_limit:800000,api_endpoint:'',config:configuredReasoning},error:null})}),
      rpc: vi.fn() };
    keyState.configured = false;
    try {
      await expect(saveModuleSkill(db as never, randomUUID(), input)).rejects.toThrow('请先在后台“第三方密钥”页填写 OpenRouter 密钥');
      expect(db.rpc).not.toHaveBeenCalled();
    } finally { keyState.configured = true; }
  });
  it('publishes a configured model that the old fixed model list never allowed', async () => {
    const input = moduleInput(), config = {reasoning:{...configuredReasoning.reasoning,catalog:{...configuredReasoning.reasoning.catalog,model:'deepseek/deepseek-v4.1-flash'}}};
    const db = { from:()=>({select(){return this;},eq(){return this;},maybeSingle:async()=>({data:null,error:null}),single:async()=>({data:{id:input.module.model_id,name:'DeepSeek',
      model_id:'deepseek/deepseek-v4.1-flash',provider:'openai',is_active:'true',max_tokens:4096,input_limit:800000,api_endpoint:'',config},error:null})}),
      rpc: vi.fn().mockResolvedValue({ data: { moduleId: input.moduleId }, error: null }) };
    await saveModuleSkill(db as any, randomUUID(), input); expect(db.rpc).toHaveBeenCalledOnce();
  });
  it('carries an explicit per-field elicitation declaration into the published workflow', () => {
    const input = moduleInput();
    input.steps[0].information = [
      { id: 'owned_fact', title: '用户自有事实', required: true, elicitation: 'user_fact' },
      { id: 'agent_deliverable', title: '导师成果建议', required: true, elicitation: 'agent_proposal' },
    ];
    const published = prepareModuleSkill(input).workflow.steps[0].information;
    // Both values survive identically, and nothing rewrites them.
    expect(published).toEqual([
      { id: 'owned_fact', title: '用户自有事实', required: true, elicitation: 'user_fact' },
      { id: 'agent_deliverable', title: '导师成果建议', required: true, elicitation: 'agent_proposal' },
    ]);
  });
  it('publishes exactly the steps and questions declared in the uploaded workflow file', () => {
    const input = moduleInput();
    input.kind = 'social';
    input.steps = [
      {title:'需求确认',resources:['SKILL.md'],information:[{id:'product',title:'产品与服务',required:true}]},
      {title:'效果验证',resources:['SKILL.md'],information:[{id:'measure',title:'如何验证效果',required:true}]},
    ];
    input.files.push({path:'workflow.yaml',base64:Buffer.from(
      'kind: social\nsteps:\n  - title: 需求确认\n    resources: [SKILL.md]\n    information:\n      - id: product\n        title: 产品与服务\n        required: true\n  - title: 效果验证\n    resources: [SKILL.md]\n    information:\n      - id: measure\n        title: 如何验证效果\n        required: true\n',
    ).toString('base64')});
    expect(prepareModuleSkill(input).workflow.steps.map(step=>step.title))
      .toEqual(['需求确认','效果验证']);
    input.steps[1].information![0].title='旧问题';
    expect(()=>prepareModuleSkill(input)).toThrow('不一致');
  });
  it('A2: publishes a derived-content Skill; its contentSource stays in the package, not in the stored workflow', () => {
    const input = moduleInput();
    input.steps = [{ title: '出分镜', resources: ['SKILL.md'] }];
    input.files.push({path:'workflow.yaml',base64:Buffer.from(
      'kind: document\ncontentSource: script\nsteps:\n  - title: 出分镜\n    resources: [SKILL.md]\n').toString('base64')});
    const prepared = prepareModuleSkill(input);
    expect(JSON.stringify(prepared.workflow)).not.toContain('contentSource');
    expect(prepared.files.some(file => file.path === 'workflow.yaml')).toBe(true);
  });
  it('keeps an older revision without the property valid and publishable', async () => {
    const input = moduleInput();
    input.steps[0].information = [{ id: 'legacy_fact', title: '旧版字段', required: true, profileKey: 'legacy_fact' }];
    const published = prepareModuleSkill(input).workflow.steps[0].information;
    expect(published).toEqual([{ id: 'legacy_fact', title: '旧版字段', required: true, profileKey: 'legacy_fact' }]);
    expect(published?.[0]).not.toHaveProperty('elicitation');
    const db = { from:()=>({select(){return this;},eq(){return this;},maybeSingle:async()=>({data:null,error:null}),single:async()=>({data:{id:input.module.model_id,name:'Qwen',model_id:'qwen/qwen3.8-27b',provider:'openai',is_active:'true',max_tokens:4096,input_limit:800000,api_endpoint:'',config:configuredReasoning},error:null})}), rpc: vi.fn().mockResolvedValue({ data: { moduleId: input.moduleId }, error: null }) };
    await expect(saveModuleSkill(db as any, randomUUID(), input)).resolves.toBeTruthy();
    expect(db.rpc).toHaveBeenCalledOnce();
  });
  it('rejects an invalid elicitation value and unknown field properties before any write', async () => {
    for (const change of [
      (x: ModuleSkillInput) => { x.steps[0].information = [{ id: 'f', title: '字段', required: true, elicitation: 'proposal' as never }]; },
      (x: ModuleSkillInput) => { x.steps[0].information = [{ id: 'f', title: '字段', required: true, elicitation: 'AGENT_PROPOSAL' as never }]; },
      (x: ModuleSkillInput) => { x.steps[0].information = [{ id: 'f', title: '字段', required: true, inferred: true } as never]; },
    ]) {
      const db = { rpc: vi.fn() }, input = moduleInput(); change(input);
      expect(() => prepareModuleSkill(input)).toThrow();
      await expect(saveModuleSkill(db as any, randomUUID(), input)).rejects.toThrow();
      expect(db.rpc).not.toHaveBeenCalled();
    }
  });
});

describe('bounded organizer descriptions in pinned workflows',()=>{
 function withDescription(description?:unknown) {
  const input=moduleInput();
  input.reportGeneration={resources:['SKILL.md'],sections:['Synthetic report'],maxCharacters:12000};
  input.steps[0]!.information=[{id:'schedule',title:'Schedule',required:true,
   ...(description!==undefined?{description:description as string}:{}),elicitation:'agent_proposal'}];
  const manifest={kind:input.kind,steps:input.steps,reportGeneration:input.reportGeneration};
  // JSON is a YAML subset; preserve byte identity through publication validation.
  input.files.push({path:'workflow.yaml',base64:Buffer.from(JSON.stringify(manifest)).toString('base64')});
  return {input,manifest};
 }
 it.each([undefined,'首月具体排期，不是赛道。','字'.repeat(400)])('round-trips old and described revisions, preserving reportGeneration',description=>{
  const {input,manifest}=withDescription(description);
  expect(parseWorkflowManifest(JSON.stringify(manifest))).toEqual(manifest);
  const prepared=prepareModuleSkill(input);
  expect(prepared.workflow.steps[0]!.information).toEqual(input.steps[0]!.information);
  expect(prepared.workflow.reportGeneration).toEqual(input.reportGeneration);
  expect(workflowSchema.parse(prepared.workflow)).toEqual(prepared.workflow);
 });
 it.each(['','   ','字'.repeat(401),null,42])('rejects invalid descriptions at both publication and read boundaries',description=>{
  const {input,manifest}=withDescription(description);
  expect(()=>parseWorkflowManifest(JSON.stringify(manifest))).toThrow();
  expect(()=>prepareModuleSkill(input)).toThrow();
  const valid=prepareModuleSkill(withDescription().input).workflow;
  Object.assign(valid.steps[0]!.information![0]!,{description});
  expect(workflowSchema.safeParse(valid).success).toBe(false);
 });
 it('rejects a submitted description different from the immutable manifest',()=>{
  const {input}=withDescription('首月计划');
  input.steps[0]!.information![0]!.description='已经完成的成果';
  expect(()=>prepareModuleSkill(input)).toThrow('workflow.yaml 与提交的步骤或问题不一致');
 });
});

// POSITIONING-FIX 2026-12-07: a model newly put on a module must be admitted for its conversations; one it already uses is not checked.
it('refuses to publish a module with a newly chosen model that has no conversation admission, before anything is written', async () => {
  const input = moduleInput();
  const db = (current: string | null) => ({ from: () => ({ select() { return this; }, eq() { return this; },
    maybeSingle: async () => ({ data: current ? { model_id: current, skill_id: 'bound' } : null, error: null }),
    single: async () => ({ data: { id: input.module.model_id, name: 'Qwen', model_id: 'qwen/qwen3.8-27b', provider: 'openai', is_active: 'true',
      max_tokens: 4096, input_limit: 800000, api_endpoint: '', config: configuredReasoning }, error: null }) }),
    rpc: vi.fn().mockResolvedValue({ data: { moduleId: input.moduleId }, error: null }) });
  admission.ok = false; admission.checked = [];
  const fresh = db(null);
  await expect(saveModuleSkill(fresh as never, randomUUID(), input)).rejects.toThrow('MODULE_MODEL_NOT_ADMITTED');
  expect(fresh.rpc).not.toHaveBeenCalled();
  expect(admission.checked).toEqual([input.module.model_id]);
  // The module already uses this model: republishing its Skill is not held back by it.
  const kept = db(input.module.model_id);
  await expect(saveModuleSkill(kept as never, randomUUID(), { ...input, expectedUpdatedAt: '2026-12-07T00:00:00.000Z' })).resolves.toBeTruthy();
  expect(admission.checked).toHaveLength(1);
  admission.ok = true;
});
