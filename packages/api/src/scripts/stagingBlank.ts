/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Controller only. Not a migration. Read the staging DB URL from stdin, never argv or application configuration.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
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

export function stagingConnection(input: string): pg.ClientConfig {
  const url = new URL(input.trim());
  const direct = url.hostname === 'db.' + project + '.supabase.co' && url.username === 'postgres';
  const pool = /^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname)
    && url.username === 'postgres.' + project;
  const port = Number(url.port || 5432);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || (!direct && !pool)
    || (port !== 5432 && !(pool && port === 6543)) || url.pathname !== '/postgres'
    || !url.password || url.hash || (url.search && !['?sslmode=require', '?sslmode=verify-full'].includes(url.search))) {
    throw new Error('拒绝未知数据库');
  }
  return {
    host: url.hostname, port, database: 'postgres', user: url.username, password: decodeURIComponent(url.password),
    ssl: { rejectUnauthorized: true }, connectionTimeoutMillis: 10000,
  };
}

type Action = 'register' | 'withdraw' | 'status';
type Query = (statement: string, args?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

export async function applyTemplate(query: Query, action: Action, actor: string) {
  z.string().uuid().parse(actor);
  z.enum(['register', 'withdraw', 'status']).parse(action);
  const { descriptor, files, workflow } = blankTemplate();
  await query(action === 'status' ? 'BEGIN READ ONLY' : 'BEGIN');
  try {
    await query("SET LOCAL lock_timeout = '3s'");
    await query("SET LOCAL statement_timeout = '15s'");
    await query('SET LOCAL search_path = public, pg_temp');
    if (action !== 'status') await query('SELECT pg_advisory_xact_lock(hashtextextended($1, 4150))', [registration]);
    const admin = await query(`SELECT 1 FROM profiles WHERE id=$1 AND role='admin' AND status='active'
      AND is_deleted='false'`, [actor]);
    if (admin.rows.length !== 1) throw new Error('需要测试站已有的管理员');
    const found = await query(`SELECT id FROM artifact_workflows WHERE id=$1 OR module_id=$2 OR skill_id=$3`
      + (action === 'status' ? '' : ' FOR UPDATE'), [registration, moduleId, skillId]);
    if (!found.rows.length && action === 'register') {
      await query('INSERT INTO skills(id,skill_key,created_by) VALUES($1,$2,$3)', [skillId, registration, actor]);
      await query(`INSERT INTO modules(id,title,skill_id,model_id,active,social_media_related,required_member_level)
        VALUES($1,$2,$3,NULL,true,false,'pro')`, [moduleId, notice, skillId]);
      await query('SELECT atomic_publish_skill_package($1,$2,$3,$4,0,$5,$6,$7)',
        [skillId, actor, revision, request, descriptor, packageHashPayload(descriptor), JSON.stringify(files)]);
      await query(`INSERT INTO artifact_workflows(id,module_id,skill_id,revision_id,workflow,label,enabled)
        VALUES($1,$2,$3,$4,$5,$6,false)`, [registration, moduleId, skillId, revision, workflow, notice]);
    } else if (!found.rows.length) {
      await query('COMMIT');
      return '未登记';
    } else if (found.rows.length !== 1) throw new Error('模块被复用');

    const check = async () => {
      const result = await query(`SELECT w.enabled,m.active FROM artifact_workflows w
        JOIN modules m ON m.id=w.module_id AND m.skill_id=w.skill_id
        JOIN skills s ON s.id=w.skill_id AND s.skill_key=w.id
        JOIN skill_packages p ON p.revision_id=w.revision_id AND p.skill_id=w.skill_id
        WHERE w.id=$1 AND m.id=$2 AND s.id=$3 AND w.revision_id=$4 AND p.request_id=$5
          AND w.workflow=$6::jsonb AND w.label=$7 AND m.title=$7 AND p.manifest=$8::jsonb
          AND m.model_id IS NULL AND m.report_model_id IS NULL AND NOT m.social_media_related
          AND m.required_member_level='pro' AND s.published_version=1 AND s.status='published'
          AND opc_is_positioning_workflow(w.workflow)`,
      [registration, moduleId, skillId, revision, request, workflow, notice, descriptor]);
      if (result.rows.length !== 1) throw new Error('已有登记与模拟模板不符');
      return result.rows[0];
    };
    let row = await check();
    if (action !== 'status') {
      const enable = action === 'register';
      if (enable) {
        const capacity = await query('SELECT 1 WHERE (SELECT count(*) FROM artifact_workflows WHERE enabled AND id<>$1)<100', [registration]);
        if (!capacity.rows.length) throw new Error('登记数达到上限');
      }
      if (row.active !== enable) await query('UPDATE modules SET active=$2 WHERE id=$1 AND skill_id=$3', [moduleId, enable, skillId]);
      if (enable) {
        await query('SELECT artifact_validate_workflow($1,read_skill_package($2,$3,$4,$5,NULL,NULL)),opc_information_schema($1)',
          [workflow, actor, moduleId, skillId, revision]);
      }
      if (row.enabled !== enable) await query('UPDATE artifact_workflows SET enabled=$2 WHERE id=$1 AND module_id=$3', [registration, enable, moduleId]);
      row = await check();
      if (row.enabled !== enable || row.active !== enable) throw new Error('登记状态异常');
    }
    if (row.enabled !== row.active) throw new Error('模块与登记状态不一致');
    await query('COMMIT');
    return row.enabled ? '已启用' : '已撤回';
  } catch (error) {
    await query('ROLLBACK');
    throw error;
  }
}

async function main() {
  const action = z.enum(['register', 'withdraw', 'status']).parse(process.argv[2]);
  const actor = z.string().uuid().parse(process.argv[3]);
  if (process.argv.length !== 4 || process.stdin.isTTY) throw new Error('请使用标准输入');
  const client = new pg.Client(stagingConnection(readFileSync(0, 'utf8')));
  try {
    await client.connect();
    const state = await applyTemplate((sql, args) => client.query(sql, args), action, actor);
    console.log(registration, state);
  } finally {
    await client.end();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    const reason = error instanceof z.ZodError ? '参数错误' : error instanceof pg.DatabaseError ? '数据库拒绝' : '操作异常';
    console.error(reason, '测试站模拟模板操作未确认。请先核对参数、管理员、连接及 status 结果，勿盲目重试。');
    process.exitCode = 1;
  });
}
