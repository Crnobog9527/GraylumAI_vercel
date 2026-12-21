/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { adminMenuGroups, adminMenuItems, getAdminPageMeta } from './adminNav';

describe('admin menu', () => {
  it('pins the dashboard, users and modules at the top, without a heading', () => {
    expect(adminMenuGroups[0].title).toBe('');
    expect(adminMenuGroups[0].items.map(item => item.href)).toEqual(['/admin', '/admin/users', '/admin/prompts']);
    expect(adminMenuGroups.slice(1).every(group => group.title.length > 0)).toBe(true);
  });

  it('lists every entry once and every entry leads to a real page', () => {
    const hrefs = adminMenuItems.map(item => item.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    expect(new Set(adminMenuItems.map(item => item.name)).size).toBe(hrefs.length);
    for (const href of hrefs) {
      const page = new URL(`../../app/(zh-hans)${href.split('#')[0]}/page.tsx`, import.meta.url);
      expect(existsSync(page), href).toBe(true);
    }
  });

  it('names a page after the entry that owns it', () => {
    expect(getAdminPageMeta('/admin').name).toBe('仪表盘');
    expect(getAdminPageMeta('/admin/users').name).toBe('用户管理');
    expect(getAdminPageMeta('/admin/publish-monitor').name).toBe('数据复盘');
    expect(getAdminPageMeta('/admin/publish-monitor/cleanup').name).toBe('外部待处理');
    expect(getAdminPageMeta('/admin/refunds').name).toBe('月付退款');
    expect(getAdminPageMeta('/admin/usersx').name).toBe('仪表盘');
    expect(getAdminPageMeta(null).name).toBe('仪表盘');
  });
});
