/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { parseReportBody, REPORT_DATA_FENCE } from '../../shared/reportData';
import { readCaptureOutput } from '../../shared/conversationCapture';
import { confirmedReportFacts } from '../report/contract';
import type { ArtifactSnapshot } from '../artifacts/public';
import { withConfirmedCopy, applyConfirmedCopy } from './confirmedCopy';

const schema = [{ id: 'profile_kit' }, { id: 'positioning' }];
const draft = { s: { schema } };
const patch = { stepId: 's', fieldId: 'profile_kit', value: '模型旧稿', status: 'provisional', nature: 'decision', basis: 'agent_proposal' };
const summary = { inputKind: 'answer', patches: [patch], notes: [] };
it('keeps a multiline correction through organizer, confirmation and the saved report data', () => {
  const bio = '我的文字，保留  空格。\n\n' + '第二行。'.repeat(72) + '\n- https://example.org/';
  const capture = withConfirmedCopy({ ...summary, finalCopy: [{ key: 'bio', start: '我的文字', end: 'example.org/' }] }, '我修改优化了一下： \n' + bio + '\n用这个版本做简介。', draft);
  const value = readCaptureOutput(JSON.stringify(capture), draft)!.patches[0]!.value;
  expect(value).toContain(bio);
  const later = { s: { schema, values: { profile_kit: { value } } } };
  expect(withConfirmedCopy(summary, '下一步', later)).toMatchObject({ patches: [] });
  const change = withConfirmedCopy({ ...summary, finalCopy: [{ key: 'name', start: '小店', end: '小店' }] }, '名称就用：小店', later);
  const kit = readCaptureOutput(JSON.stringify(change), draft)!.patches[0]!.value;
  const position = withConfirmedCopy({ ...summary, patches: [], finalCopy: [{ key: 'statement', start: '只讲实操', end: '只讲实操' }] }, '一句话定位定为：只讲实操', draft);
  const statement = readCaptureOutput(JSON.stringify(position), draft)!.patches[0]!.value;
  const source = confirmedReportFacts({ workflow: { steps: [{ id: 's' }] },
    steps: { s: { valid: true, confirmationId: 'confirmed', body: [kit,statement].join('\n') } } } as unknown as ArtifactSnapshot);
  const old = { v: 1, field: 'accountKit', value: { name: '旧名', bio: '旧稿', avatar: '保留头像',
    rejected: [], handle: '原账号', naming: '说明', hook: '特点', boundary: '范围' } };
  const result = applyConfirmedCopy(['## 七', '正文', REPORT_DATA_FENCE, JSON.stringify(old), '```'].join('\n'), source.serialized);
  expect(result.complete).toBe(true);
  expect(parseReportBody(result.body).data?.data).toMatchObject({ accountKit: { name: '小店', bio, avatar: '保留头像' },
    positioning: { statement: '只讲实操' } });
  expect(result.body).not.toContain('旧稿');
});
it('does not turn an ambiguous reply into copy', () => {
  expect(withConfirmedCopy(summary, '这版怎么样？', draft)).toBe(summary);
});

it('keeps the prior field and warns on a bad quotation or an overlong decision', () => {
  for (const words of ['其他内容', '起点' + '字'.repeat(400) + '结束']) {
    const alerts: string[] = [];
    const result = withConfirmedCopy({ ...summary, finalCopy: [{ key: 'bio', start: '起点', end: '结束' }] },
      words, draft, msg => alerts.push(msg));
    expect(alerts[0]).toContain('未替换');
    expect(result).toMatchObject({ patches: [] });
  }
});

it('merges remaining profile changes while preserving the original, and allows rejecting a pending suggestion', () => {
  const value = '【简介定稿】用户原文【完】\n头像用红色';
  const pendingSuggestion = { value, nature: 'decision', basis: 'user_statement' };
  const state = { s: { schema, meta: { profile_kit: { pendingSuggestion } } } };
  const avatar = { ...patch, value: '【简介定稿】模型改写【完】\n头像用蓝色' };
  const update = withConfirmedCopy({ ...summary, patches: [avatar] }, '头像换蓝色', state);
  expect(update).toMatchObject({ patches: [{ ...avatar, value: '【简介定稿】用户原文【完】\n头像用蓝色' }] });
  const withdrawals = [{ stepId: 's', fieldId: 'profile_kit' }];
  const rejected = withConfirmedCopy({ ...summary, patches: [], withdrawals }, '撤回这条建议', state);
  expect(rejected).toMatchObject({ patches: [], withdrawals });
  const alerts: string[] = [];
  const long = { ...summary, patches: [{ ...avatar, value: '颜'.repeat(400) }] };
  expect(withConfirmedCopy(long, '头像换蓝色', state, msg => alerts.push(msg))).toMatchObject({ patches: [] });
  expect(alerts[0]).toContain('未替换');
});
