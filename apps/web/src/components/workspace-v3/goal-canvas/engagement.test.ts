/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { engagementFor } from './engagement';

const yt = { platform: 'youtube', target: 3000 } as const;
const x = { platform: 'x', target: 5000 } as const;
const values = { likes: 20, comments: 0, shares: null, rates: null };
it('按平台取整，缺失和实际为零分开显示', () => {
  const result = engagementFor([yt], [{ ...values, platform: 'youtube' }]);
  expect(result.note).toBe('起步估算');
  expect(result.values.map(v => [v.actual, v.target])).toEqual([[20,120],[0,12],[null,14]]);
});
it('X 没有个人比例时单独显示实际数，合计剔除', () => {
  const entries = [{ ...values, platform: 'x' as const }];
  expect(engagementFor([x], entries).values[0]).toMatchObject({ actual: 20, target: null });
  const mixed = engagementFor([x,yt], entries);
  expect(mixed.note).toContain('不含 X');
  expect(mixed.values[0]).toMatchObject({ actual: null, target: 120 });
});
it('采用本阶段冻结的个人比例，不用默认值替换零', () => {
  const personal = engagementFor([x], [{ ...values, platform: 'x', rates: [0,0.01,0.02] }]);
  expect(personal.note).toBe('按你最近的作品算');
  expect(personal.values.map(v => v.target)).toEqual([0,50,100]);
});
