/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { shownBusinessName, trackName } from './positioning-name';

const info = (status: string, value: string) => ({ s1: { schema: [{ id: 'goal', title: '目标' }, { id: 'track', title: '赛道与内容' }],
  values: { goal: { value: '赚钱', status: 'confirmed' }, track: { value, status } } } });

describe('定位分析的名字 (Owner 2026-12-20, g-graylum#1193)', () => {
  it('takes the first clause of the confirmed 赛道与内容, shortened', () => {
    expect(trackName(info('confirmed', 'AI 餐饮摄影，面向海外华人小餐馆'))).toBe('AI 餐饮摄影');
    expect(trackName(info('confirmed', '计划以技术前沿实践者视角结合行业案例解析AI是否能接入实际工作'))).toBe('计划以技术前沿实践者视角结合行业案例解析AI是…');
    expect(trackName(info('provisional', 'AI 餐饮摄影'))).toBeNull();
    expect(trackName(undefined)).toBeNull();
  });
  it('shows 新的定位分析 with the day instead of 未命名业务', () => {
    expect(shownBusinessName('未命名业务', '2026-12-20T08:00:00Z')).toBe('新的定位分析 · 12/20');
    expect(shownBusinessName('AI 餐饮摄影')).toBe('AI 餐饮摄影');
    expect(shownBusinessName(undefined)).toBe('新的定位分析');
  });
});
