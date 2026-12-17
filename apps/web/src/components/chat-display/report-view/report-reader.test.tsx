/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SAMPLE_REPORT_DATA as sample } from '@repo/api/src/shared/reportDataSample';
import type { ReportData } from '@repo/api/src/shared/reportData';
import { ReportReader } from './report-reader';

const render = (data: ReportData) => renderToStaticMarkup(<ReportReader body="## 旧报告正文" data={{ v: 1, data, fallback: {}, dropped: [] }}/>);
it('summarizes checked fields and keeps the full text closed', () => {
  const html = render(sample);
  for (const value of ['30 秒看懂', '展开完整报告', sample.positioning!.statement, sample.thisWeek![2].action,
    sample.accountKit!.bio, sample.plan30!.weeks[0].watch, sample.funnel![0].price]) expect(html).toContain(value);
  expect(html).not.toContain('旧报告正文');
});
it('omits missing fields and never rounds fractional allocations into posts', () => {
  const html = render({ content: { ...sample.content!, mix: [{kind:'traffic',share:55},{kind:'trust',share:45}] } });
  expect(html).toContain('55%');
  expect(html).not.toMatch(/每发 10 条|账号三件套/);
  expect(render({})).toContain('旧报告正文');
});
it('translates leaked keys in old report text without changing an English sentence or link', () => {
  const body = '详见 topics、roadmap、plan30、funnel、assumptions。\n\nOur goal is safety. [参考](https://example.org/topics)';
  const html = renderToStaticMarkup(<ReportReader body={body}/>);
  expect(html).toContain('选题清单、起号路线图');
  expect(html).not.toMatch(/plan30|funnel|assumptions/);
  expect(html).toContain('Our goal is safety.');
  expect(html).toContain('https://example.org/topics');
});
