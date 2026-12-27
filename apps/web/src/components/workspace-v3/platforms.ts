/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { PlatformId } from './workspace-types';

/**
 * How each platform is called and what it calls its own numbers. `reach` says what kind of number a post's reach is: X reports
 * impressions (展示), the others views (播放). The two are never added together (Owner 2026-12-26).
 */
export const PLATFORMS: Record<PlatformId, { name: string; reach: 'views' | 'impressions'; fans: string; monthReach: string;
  monthLikes: string; monthPosts: string }> = {
  instagram: { name: 'Instagram', reach: 'views', fans: '粉丝', monthReach: '本月播放', monthLikes: '本月点赞', monthPosts: '本月帖子' },
  tiktok: { name: 'TikTok', reach: 'views', fans: '粉丝', monthReach: '本月播放', monthLikes: '本月获赞', monthPosts: '本月视频' },
  youtube: { name: 'YouTube', reach: 'views', fans: '订阅者', monthReach: '本月播放', monthLikes: '本月点赞', monthPosts: '本月视频' },
  x: { name: 'X', reach: 'impressions', fans: '关注者', monthReach: '本月展示', monthLikes: '本月喜欢', monthPosts: '本月帖子' },
};
export const PLATFORM_IDS = Object.keys(PLATFORMS) as PlatformId[];
export const isPlatformId = (value: unknown): value is PlatformId => PLATFORM_IDS.some(id => id === value);

/** Auto-generated account keys are identifiers, not public names. */
export function accountDisplayName(name: string, brandName: string) {
  const label = name.trim();
  return !label || /^@?(?:instagram|tiktok|youtube|x)-[a-f0-9]{8}$/i.test(label) ? brandName : label;
}
