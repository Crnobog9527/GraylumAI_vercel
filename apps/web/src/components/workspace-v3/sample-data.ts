/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { PlatformId, PlatformPublication, WorkspaceSummary } from './workspace-types';

const published = (platform: PlatformId, publishedOn: string, reach: number | null, likes: number | null): PlatformPublication =>
  ({ platform, status: 'published', publishedOn, reach, likes });

/**
 * Invented data for the unfinished shell, shown with the 示例数据 mark. Fixed dates, so a page looks the same whenever it is
 * opened. It holds the cases the numbers must get right: one work on several platforms, a failed and a scheduled publication, a
 * work of the month before, a number the platform did not give, and a brand with a single platform.
 */
export const SAMPLE_WORKSPACE: WorkspaceSummary = {
  source: 'sample',
  asOf: '2026-12-26',
  brands: [
    {
      id: 'sample-bakery',
      name: '阿宁的私房烘焙',
      platforms: [
        { platform: 'instagram', name: '阿宁的私房烘焙', handle: '@sample.bakery', fans: 1379, weekNewFans: 16 },
        { platform: 'tiktok', name: '阿宁做蛋糕', handle: '@sample.bakery', fans: 2143, weekNewFans: 22 },
        { platform: 'x', name: '阿宁', handle: '@sample_bakery', fans: 146, weekNewFans: 0 },
      ],
      works: [
        { id: 'bakery-1', title: '不太甜的奶油，我是怎么调出来的', publications: [
          published('instagram', '2026-12-03', 4210, 236), published('tiktok', '2026-12-03', 6120, 214), published('x', '2026-12-04', 420, 18)] },
        { id: 'bakery-2', title: '一个 6 寸蛋糕的成本，拆给你看', publications: [
          published('instagram', '2026-12-10', 3568, 187), published('tiktok', '2026-12-10', 3346, 131)] },
        { id: 'bakery-3', title: '客人说「不要太甜」，我到底减了多少糖', publications: [
          published('instagram', '2026-12-18', 3100, 170), published('tiktok', '2026-12-18', 2100, 93), published('x', '2026-12-18', 220, 9)] },
        { id: 'bakery-4', title: '圣诞周还剩 2 个定制名额', publications: [
          { platform: 'instagram', status: 'scheduled', publishedOn: null, reach: null, likes: null },
          { platform: 'tiktok', status: 'failed', publishedOn: null, reach: null, likes: null }] },
        { id: 'bakery-5', title: '第一次接婚礼蛋糕', publications: [published('instagram', '2026-11-20', 5230, 301)] },
      ],
    },
    {
      id: 'sample-plants',
      name: '小禾的阳台植物',
      platforms: [{ platform: 'youtube', name: '小禾的阳台植物', handle: '@SampleBalcony', fans: null, weekNewFans: null }],
      works: [
        { id: 'plants-1', title: '朝北的阳台能养什么', publications: [published('youtube', '2026-12-12', 1860, null)] },
      ],
    },
  ],
};
