/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { REPORT_DATA_FIELDS, BASIS } from '../../shared/reportDataSpec';
import { parseReportBody } from '../../shared/reportData';

// Never copy Markdown, invalid field fallbacks, links, or the source data block into the free response.
export function reportDiagnosis(raw: string) {
  const data = parseReportBody(raw).data?.data;
  const topic = data?.topics?.[0];
  const platform = data?.platforms?.find(row => row.role === 'main');
  if (!data?.positioning || !platform || !topic) return null;
  const { situation, goal, audience, benchmarks, accountKit, positioning } = data;
  const feasibility: Record<string, string> = REPORT_DATA_FIELDS.goal.fields.feasibility.values;
  const sections: { title: string; lines: string[] }[] = [];
  const add = (title: string, ...lines: Array<string | undefined>) => {
    const values = lines.filter((v): v is string => !!v);
    if (values.length) sections.push({ title, lines: values });
  };
  const sourced = (label: string, rows: { point: string; basis: string }[]) =>
    rows.map(row => label + ' · ' + row.point + '（' + BASIS.values[row.basis] + '）');
  add('一句话结论', data.summary ?? positioning.verdict);
  if (situation) add('现状盘点', situation.resources, ...sourced('优势', situation.strengths),
    ...sourced('限制', situation.limits), ...sourced('待补充', situation.missing));
  if (goal) add('目标和可行性', goal.primary, goal.outcome, feasibility[goal.feasibility],
    ...goal.pros.map(v => '有利条件 · ' + v), ...goal.cons.map(v => '不利条件 · ' + v), ...goal.unknowns.map(v => '待核实 · ' + v));
  if (audience) add('受众', audience.core, ...audience.groups.map(g => [g.name, g.job, g.pain, BASIS.values[g.basis]].join(' · ')));
  add('平台选择', ...data.platforms!.map(p => [p.role === 'main' ? '主平台' : '辅助平台', p.platform, ...p.reasons].join(' · ')));
  if (benchmarks) add('对标账号分析', ...benchmarks.accounts.map(b => [b.platform, b.account, b.category, b.takeaway].join(' · ')),
    benchmarks.todo?.next);
  add('账号定位', positioning.statement, positioning.verdict, positioning.value,
    ...positioning.differentiators.map(d => d.point + ' · ' + d.evidence));
  if (accountKit) add('账号三件套', accountKit.name, accountKit.handle, accountKit.avatar, accountKit.bio);
  if (data.compliance) add('合规提醒', ...data.compliance.map(c => [c.topic, c.risk, c.advice].join(' · ')));
  return {
    statement: data.positioning.statement,
    verdict: data.positioning.verdict,
    audience: data.audience?.core,
    platform: platform.platform,
    reasons: platform.reasons,
    sample: topic.title, sections,
  };
}

export function diagnosisText(diagnosis: ReturnType<typeof reportDiagnosis>) {
  if (!diagnosis) return '';
  return [diagnosis.statement, diagnosis.verdict, diagnosis.audience, diagnosis.platform,
    ...diagnosis.reasons, '只读选题样例', diagnosis.sample].filter(Boolean).join('\n');
}
