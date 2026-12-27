/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { isPositioningWorkflow } from '../services/opc/positioningWorkflow';
import { applyTemplate, blankTemplate, stagingConnection } from './stagingBlank';

const actor = '00000000-0000-4000-8000-000000000001';
const ref = 'gvcpmcunmfrbxuwimxfa';
function testConnection(host: string, user: string) {
  const url = new URL('postgresql://' + host + '/postgres');
  url.username = user;
  url.password = randomUUID();
  return url.href;
}
const direct = testConnection('db.' + ref + '.supabase.co:5432', 'postgres');
const pool = testConnection('aws-0-region.pooler.supabase.com:6543', 'postgres.' + ref);

it('only accepts TLS connections pinned to staging, without host overrides', () => {
  expect(stagingConnection(direct).ssl).toEqual({ rejectUnauthorized: true });
  expect(stagingConnection(pool).user).toBe('postgres.' + ref);
  for (const raw of [pool.replace(ref, 'other'), direct.replace(ref, 'other'), direct.replace('.co:', '.co.example:'),
    pool.replace('.com:', '.com.example:'), direct + '?host=other', pool + '?sslmode=disable', direct.slice(0, -2), '']) {
    expect(() => stagingConnection(raw)).toThrow();
  }
});

it('pins an immutable three-step document with seven required fields and no generation', () => {
  const template = blankTemplate();
  expect(blankTemplate()).toEqual(template);
  const { workflow } = template;
  expect(workflow).toMatchObject({ id: 'sim-blank-seven', kind: 'document', version: 1 });
  expect(isPositioningWorkflow(workflow)).toBe(true);
  expect(workflow.reportGeneration).toBeUndefined();
  expect(workflow.report.title).toBe('模拟报告，内容不是真实分析');
  expect(workflow.report.sections[0].title).toContain(workflow.report.title);
  expect(workflow.steps.map(step => step.information?.map(field => field.id))).toEqual([
    ['goal', 'topic', 'audience'], ['platform', 'reference'], ['limits', 'resources'],
  ]);
  for (const step of workflow.steps) {
    for (const field of step.information!) {
      expect(field.required).toBe(true);
      expect(field.profileKey).toBe(field.id + '_' + step.id);
    }
  }
});

function fixture(initial?: boolean, issue?: 'admin' | 'mismatch' | 'capacity') {
  const log: string[] = [];
  let active = initial;
  let enabled = initial;
  async function query(sql: string, params?: unknown[]) {
    log.push(sql);
    if (sql.startsWith('SELECT 1 FROM profiles')) return { rows: issue === 'admin' ? [] : [{}] };
    if (sql.startsWith('SELECT 1 WHERE')) return { rows: issue === 'capacity' ? [] : [{}] };
    if (sql.startsWith('SELECT id FROM artifact_workflows')) return { rows: enabled === undefined ? [] : [{}] };
    if (sql.startsWith('INSERT INTO modules')) active = true;
    if (sql.startsWith('INSERT INTO artifact_workflows')) enabled = false;
    if (sql.startsWith('SELECT w.enabled')) return { rows: issue === 'mismatch' ? [] : [{ active, enabled }] };
    if (sql.startsWith('UPDATE artifact_workflows')) {
      expect(params?.[0]).toBe('sim-blank-seven');
      enabled = params?.[1] === true;
    }
    if (sql.startsWith('UPDATE modules')) {
      expect(params?.[0]).toBe('41500000-0000-4000-8000-000000004403');
      active = params?.[1] === true;
    }
    return { rows: [] };
  }
  return { log, query };
}

it('registers only once, disables without deleting, and reuses only the same package on reactivation', async () => {
  const { query, log } = fixture();
  expect(await applyTemplate(query, 'withdraw', actor)).toBe('未登记');
  for (const action of ['register', 'register', 'withdraw', 'withdraw', 'register'] as const) {
    expect(await applyTemplate(query, action, actor)).toBe(action === 'withdraw' ? '已撤回' : '已启用');
  }
  expect(log.filter(line => line.includes('atomic_publish_skill_package'))).toHaveLength(1);
  expect(log.filter(line => line.startsWith('UPDATE artifact_workflows'))).toHaveLength(3);
  expect(log.filter(line => line.startsWith('UPDATE modules'))).toHaveLength(2);
  expect(log.join('\n')).not.toMatch(/\bDELETE\b|system_settings|ai_models|opc_drafts|opc_businesses/i);
});

it('checks registration status without changing state', async () => {
  const { query, log } = fixture(true);
  expect(await applyTemplate(query, 'status', actor)).toBe('已启用');
  expect(log[0]).toBe('BEGIN READ ONLY');
  expect(log.join('\n')).not.toMatch(/\bUPDATE\b|\bINSERT\b|\bDELETE\b/i);
});

it.each(['admin', 'mismatch', 'capacity'] as const)('rolls back on %s problems', async issue => {
  const { query, log } = fixture(false, issue);
  await expect(applyTemplate(query, 'register', actor)).rejects.toThrow();
  expect(log.at(-1)).toBe('ROLLBACK');
  expect(log.join('\n')).not.toMatch(/^UPDATE /m);
});
