/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { isPositioningWorkflow } from '../services/opc/positioningWorkflow';
import { blankTemplate, stagingBlankSql } from './stagingBlank';

const actor = '00000000-0000-4000-8000-000000000001';
const ref = 'gvcpmcunmfrbxuwimxfa';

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

it('refuses an unknown linked project, an untrusted actor or an invalid command before emitting SQL', () => {
  for (const project of ['', 'other', ref + '.other']) expect(() => stagingBlankSql('status', actor, project)).toThrow();
  expect(() => stagingBlankSql('register', actor + "'; COMMIT;", ref)).toThrow();
  expect(() => stagingBlankSql('delete', actor, ref)).toThrow();
});

it.each(['register', 'withdraw', 'status'])('generates one complete guarded %s transaction and a result row', action => {
  const sql = stagingBlankSql(action, actor, ref);
  expect(stagingBlankSql(action, actor, ref)).toBe(sql);
  expect(sql).toContain("role='admin' AND status='active' AND is_deleted='false'");
  expect(sql).toContain(blankTemplate().descriptor.packageHash);
  expect(sql).toContain('opc_is_positioning_workflow');
  expect(sql).toMatch(/COMMIT;\s*SELECT [^;]+ AS status;\s*$/);
  expect(sql).not.toMatch(/\bDELETE\b|system_settings|ai_models|opc_drafts|opc_businesses|postgresql:\/\//i);
  if (action === 'status') {
    expect(sql).toContain('BEGIN READ ONLY;');
    expect(sql).not.toMatch(/\bUPDATE\b|\bINSERT\b|\bLOCK\b|atomic_publish_skill_package/i);
  } else {
    expect(sql).toContain('pg_advisory_xact_lock');
    expect(sql).toContain('FOR UPDATE');
    if (action === 'register') {
      expect(sql).toContain('atomic_publish_skill_package');
      expect(sql).toContain('>= 100');
    } else expect(sql).not.toMatch(/\bINSERT\b|atomic_publish_skill_package/i);
  }
});
