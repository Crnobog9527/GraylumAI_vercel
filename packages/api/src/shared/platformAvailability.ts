/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
/**
 * Platforms listed in the product but not open yet (Owner 2026-12-11: "小红书上线先不开", Master Plan §2.1). TikHub's
 * Xiaohongshu routes have answered HTTP 400 since 2026-11-27, so the app shows 小红书 disabled with "即将支持", and the
 * server neither calls TikHub for it nor charges: benchmark tools answer a free "coming soon" result, adding or connecting
 * a Xiaohongshu account is refused, and the daily read skips it. Data already stored on it still displays normally.
 * Re-enabling Xiaohongshu once TikHub recovers is this one line.
 */
export const XIAOHONGSHU_AVAILABLE = false;

/** The label next to a platform that is listed but not open yet. */
export const COMING_SOON_LABEL = '即将支持';
/** The reason code every refusal of a not-yet-open platform carries. */
export const PLATFORM_COMING_SOON = 'PLATFORM_COMING_SOON';

/** Whether `platform` (a stored platform code such as "xiaohongshu") is listed but not open yet. */
export function platformComingSoon(platform: string): boolean {
  return platform === 'xiaohongshu' && !XIAOHONGSHU_AVAILABLE;
}
