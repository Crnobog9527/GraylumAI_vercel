/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Controller only. Emit SQL for a single linked staging project. No DB connection or application configuration.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { makePackage, makeWorkflow } from '../services/__tests__/fixtures/artifacts';
import { validateWorkflow } from '../services/artifacts/workflow';
import { packageHash, packageHashPayload } from '../services/skills/loader';
import { validatePublication } from '../services/skills/publication';

const project = 'gvcpmcunmfrbxuwimxfa';
const registration = 'sim-blank-seven';
const moduleId = '41500000-0000-4000-8000-000000004403';
const skillId = '41500000-0000-4000-8001-000000004403';
const revision = '41500000-0000-4000-8002-000000004403';
const request = '41500000-0000-4000-8003-000000004403';
const notice = '模拟报告，内容不是真实分析';
const groups = [
  [['goal', '目标'], ['topic', '赛道与内容'], ['audience', '人群']],
  [['platform', '平台'], ['reference', '对标']],
  [['limits', '投入与限制'], ['resources', '已有条件']],
];
const titles = ['目标、内容与受众', '平台与对标', '可用条件与时间'];

export function blankTemplate() {
  const pack = makePackage(skillId);
  pack.requestId = request;
  pack.revisionId = revision;
  pack.descriptor.revisionId = revision;
  pack.descriptor.packageHash = packageHash(pack.descriptor);
  const { descriptor, files } = validatePublication(pack);
  const workflow = makeWorkflow(3);
  workflow.id = registration;
  workflow.report.title = notice;
  workflow.steps.forEach((step, index) => {
    step.title = titles[index];
    step.information = groups[index].map(([id, title]) => ({
      id, title, required: true, profileKey: id + '_' + step.id,
    }));
    workflow.report.sections[index].title = index === 0 ? notice + ' · ' + step.title : step.title;
  });
  return { descriptor, files, workflow: validateWorkflow(workflow, descriptor) };
}

// All dynamic literals in the DO block are generated here. Never splice untrusted SQL fragments into it.
function literal(text: string) {
  if (text.includes('$blank$')) throw new Error('模拟模板分隔符冲突');
  return "'" + text.replaceAll("'", "''") + "'";
}

export function stagingBlankSql(action: string, actor: string, linkedProject: string) {
  z.literal(project).parse(linkedProject);
  z.string().uuid().parse(actor);
  z.enum(['register', 'withdraw', 'status']).parse(action);
  const { descriptor, files, workflow } = blankTemplate();
  const write = action !== 'status';
  const enable = action === 'register';
  const lock = write ? ' FOR UPDATE' : '';
  const create = enable ? `
    INSERT INTO skills(id,skill_key,created_by) VALUES(v_skill,v_id,v_actor);
    INSERT INTO modules(id,title,skill_id,model_id,active,social_media_related,required_member_level)
      VALUES(v_module,v_notice,v_skill,NULL,true,false,'pro');
    PERFORM atomic_publish_skill_package(v_skill,v_actor,v_revision,v_request,0,v_manifest,
      ${literal(packageHashPayload(descriptor))},${literal(JSON.stringify(files))}::jsonb);
    INSERT INTO artifact_workflows(id,module_id,skill_id,revision_id,workflow,label,enabled)
      VALUES(v_id,v_module,v_skill,v_revision,v_flow,v_notice,false);` : ' RETURN;';
  const toggle = write ? `
  UPDATE modules SET active=${enable} WHERE id=v_module AND skill_id=v_skill AND active IS DISTINCT FROM ${enable};${enable ? `
  PERFORM artifact_validate_workflow(v_flow,read_skill_package(v_actor,v_module,v_skill,v_revision,NULL,NULL));
  PERFORM opc_information_schema(v_flow);` : ''}
  UPDATE artifact_workflows SET enabled=${enable} WHERE id=v_id AND module_id=v_module AND enabled IS DISTINCT FROM ${enable};
  IF NOT EXISTS (SELECT FROM artifact_workflows w JOIN modules m ON m.id=w.module_id AND m.skill_id=w.skill_id
    WHERE w.id=v_id AND w.module_id=v_module AND w.skill_id=v_skill AND m.active=${enable} AND w.enabled=${enable})
  THEN RAISE EXCEPTION '登记状态异常'; END IF;` : '';
  return `-- Graylum staging ${project} only. ${action}
BEGIN${write ? '' : ' READ ONLY'};
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
SET LOCAL standard_conforming_strings = on;
SET LOCAL search_path = public, pg_temp;
DO $blank$
DECLARE
  v_actor constant uuid := '${actor}';
  v_id constant text := '${registration}';
  v_module constant uuid := '${moduleId}';
  v_skill constant uuid := '${skillId}';
  v_revision constant uuid := '${revision}';
  v_request constant uuid := '${request}';
  v_notice constant text := ${literal(notice)};
  v_flow constant jsonb := ${literal(JSON.stringify(workflow))};
  v_manifest constant jsonb := ${literal(JSON.stringify(descriptor))};
  v_enabled boolean;
  v_active boolean;
BEGIN
  PERFORM 1 FROM profiles WHERE id=v_actor AND role='admin' AND status='active' AND is_deleted='false'${write ? ' FOR SHARE' : ''};
  IF NOT FOUND THEN RAISE EXCEPTION '需要测试站已有的管理员'; END IF;${write ? `
  PERFORM pg_advisory_xact_lock(hashtextextended('admin-skill-registry',72));
  PERFORM pg_advisory_xact_lock(hashtextextended(v_module::text,72));
  PERFORM pg_advisory_xact_lock(hashtextextended(v_id,4150));` : ''}
  IF EXISTS (SELECT FROM artifact_workflows WHERE id<>v_id AND (module_id=v_module OR skill_id=v_skill OR label=v_notice))
    THEN RAISE EXCEPTION '模块被复用'; END IF;
  PERFORM 1 FROM artifact_workflows WHERE id=v_id${lock};
  IF NOT FOUND THEN
    IF EXISTS (SELECT FROM skills WHERE id=v_skill OR skill_key=v_id)
      OR EXISTS (SELECT FROM modules WHERE id=v_module OR skill_id=v_skill OR title=v_notice)
      OR EXISTS (SELECT FROM skill_packages WHERE revision_id=v_revision OR request_id=v_request)
    THEN RAISE EXCEPTION '已有登记与模拟模板不符'; END IF;${create}
  END IF;
  SELECT w.enabled,m.active INTO v_enabled,v_active FROM artifact_workflows w
    JOIN modules m ON m.id=w.module_id AND m.skill_id=w.skill_id
    JOIN skills s ON s.id=w.skill_id AND s.skill_key=w.id
    JOIN skill_packages p ON p.revision_id=w.revision_id AND p.skill_id=w.skill_id
    WHERE w.id=v_id AND m.id=v_module AND s.id=v_skill AND w.revision_id=v_revision AND p.request_id=v_request
      AND w.workflow=v_flow AND w.label=v_notice AND m.title=v_notice AND p.manifest=v_manifest
      AND p.package_hash=v_manifest->>'packageHash'
      AND m.model_id IS NULL AND m.report_model_id IS NULL AND NOT m.social_media_related
      AND m.required_member_level='pro' AND s.published_version=1 AND s.status='published'
      AND opc_is_positioning_workflow(w.workflow)${lock};
  IF NOT FOUND THEN RAISE EXCEPTION '已有登记与模拟模板不符'; END IF;${enable ? `
  IF (SELECT count(*) FROM artifact_workflows WHERE enabled AND id<>v_id) >= 100
    THEN RAISE EXCEPTION '登记数达到上限'; END IF;` : ''}${toggle}
${write ? '' : "  IF v_enabled IS DISTINCT FROM v_active THEN RAISE EXCEPTION '模块与登记状态不一致'; END IF;\n"}END
$blank$;
COMMIT;
SELECT COALESCE((SELECT CASE WHEN enabled THEN '已启用' ELSE '已撤回' END
  FROM public.artifact_workflows WHERE id='${registration}'), '未登记') AS status;
`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 5) throw new Error('参数错误');
    process.stdout.write(stagingBlankSql(process.argv[2], process.argv[3], process.argv[4]));
  } catch {
    console.error('未生成 SQL。请核对命令、测试站管理员 UUID、已关联的测试项目编号及模板。');
    process.exitCode = 1;
  }
}
