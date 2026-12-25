/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { parseReportBody } from '../../shared/reportData';

// Never copy Markdown, invalid field fallbacks, links, or the source data block into the free response.
export function reportDiagnosis(raw: string) {
  const data = parseReportBody(raw).data?.data;
  const topic = data?.topics?.[0];
  const platform = data?.platforms?.find(row => row.role === 'main');
  if (!data?.positioning || !platform || !topic) return null;
  return {
    statement: data.positioning.statement,
    verdict: data.positioning.verdict,
    audience: data.audience?.core,
    platform: platform.platform,
    reasons: platform.reasons,
    sample: topic.title,
  };
}

export function diagnosisText(diagnosis: ReturnType<typeof reportDiagnosis>) {
  if (!diagnosis) return '';
  return [diagnosis.statement, diagnosis.verdict, diagnosis.audience, diagnosis.platform,
    ...diagnosis.reasons, '只读选题样例', diagnosis.sample].filter(Boolean).join('\n');
}
